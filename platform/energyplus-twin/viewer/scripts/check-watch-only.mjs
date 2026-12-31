// The packaged page and hooks of `deploy_nf.py --shadow-only` in a real browser: nothing that a person, an address or an old setting does may
// come to a command. The platform is made (tests/js/edge_page_mock.js) and counts every request, also those of the hooks.
//   node scripts/check-watch-only.mjs <package folder> <twin server> <folder for pictures>
// It starts and stops a run on the twin server. Never point it at a server you use.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { checkPhones } from './layout.mjs';

const [folder, twin, shots] = process.argv.slice(2);
if (!shots) throw new Error('usage: check-watch-only.mjs <package folder> <twin server> <folder for pictures>');
mkdirSync(shots, { recursive: true });
const require = createRequire(import.meta.url);
const { createPage, BINDINGS } = require('../../../tests/js/edge_page_mock.js');
const edgeHook = require(path.resolve(folder, 'hooks', 'edge_twin.js'));
const problems = [];
let checks = 0;
const ok = (is, text) => { checks++; if (!is) { problems.push(text); console.log('PROBLEM', text); } };

// The settings of the page come from the package, as on a device. `stale` puts back what an older installation had.
const own = JSON.parse(require('node:fs').readFileSync(path.join(folder, 'static', 'twin_config.json'), 'utf8'));
const mock = createPage(folder, { config: { bindings: own.bindings, twin } });
const { nf } = mock;
await mock.scenes.clean();
mock.config.bindings = own.bindings;
const address = await mock.listen();
/** Everything that was not a read: of the page and of both hooks. The hook of the simulated house writes its own samples, and both keep records. */
const commands = () => [...mock.requests.map((r) => `${r.method} ${r.path}`).filter((r) => !r.endsWith('/hooks/eplus-twin')), ...nf.log.filter(([m, p]) => m !== 'GET' && !p.endsWith('/configkeys') && !p.endsWith('/point/data')).map(([m, p]) => `${m} ${p}`)];
let before = 0;
const quiet = (what) => { const all = commands(); ok(all.length === before, `${what}: ${all.slice(before).join(', ')}`); before = all.length; };
const minute = () => edgeHook({ sdk: { http: nf.http, logEvent: () => {} } });

const args = process.env.BROWSER_GPU ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || undefined, args });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => { localStorage.setItem('heatRelay', 'bo.401'); localStorage.setItem('twin_config', '{"heatRelay":"bo.401"}'); });
const page = await context.newPage();
page.setDefaultTimeout(20000);
page.on('pageerror', (e) => ok(false, `exception: ${e.message}`));
const id = (name) => page.getByTestId(name);
/** What the server says of the runs. The newest first. Every step of this check is written down with it, so that an end that nobody asked for is seen. */
const trace = [];
async function runs(what) {
  const all = await (await fetch(twin + '/api/runs', { signal: AbortSignal.timeout(10000) })).json();
  const run = all[0] && { id: all[0].run_id, status: all[0].status, step: all[0].step_index, clock: all[0].clock_mode, finished: all[0].finished, last: all[0].duration_s / all[0].step_seconds, reason: all[0].error_text ?? null };
  trace.push({ at: new Date().toISOString(), what, count: all.length, ...run });
  return { count: all.length, ...run };
}
let ours = '';
/** The run that was started here still works on the server, and it is the only one that was added. */
async function works(what) {
  const now = await runs(what);
  ok(now.id === ours && now.status === 'running', `${what}: the run is ${now.id === ours ? '' : 'another one, '}${now.status} at step ${now.step} (${now.reason ?? 'no reason given'})`);
}
const TABS = ['tab-live', 'tab-schematic', 'tab-wiring'];
/** Press everything on every page that a person can press, but Start, Stop and Resume. */
async function pressAll(what) {
  for (const tab of TABS) {
    await id(tab).click();
    await page.waitForTimeout(500);
    ok(await id('relay-arm').count() === 0 && !/arm relays|arm outputs/i.test(await page.locator('body').innerText()), `${what}, ${tab}: something can be armed`);
    const names = await page.locator('button:visible:enabled').evaluateAll((all) => all.map((b, i) => [i, b.dataset.testid ?? '', b.innerText.trim()]).filter(([, t, w]) => !/^tab-|^(start|stop|resume)$/.test(t) && !/^(start|stop|resume)/i.test(w)).map(([i]) => i));
    for (const i of names) { await page.locator('button:visible:enabled').nth(i).click({ timeout: 1000 }).catch(() => undefined); }
    ok(names.length > 0, `${what}, ${tab}: nothing to press`);
  }
  quiet(`${what}: pressed everything`);
}

// 1. The package as it is, with the edge service at work and no run.
nf.see('u-zone', 60);
await minute();
await page.goto(address);
await id('workspace').waitFor();
await id('status-panel').waitFor();
await page.waitForTimeout(3000);
const said = await id('status-comparison').innerText({ timeout: 5000 }).catch(() => 'nothing');
ok(/^Not possible/.test(said) && /outdoor temperature, what the equipment does/.test(said), `the comparison says ${said}`);
ok(/this package only watches/.test(await id('workspace').innerText()), 'the head does not say that the package only watches');
await page.screenshot({ path: path.join(shots, 'watch-only.png') });
quiet('opening the page');
await pressAll('as packaged');

// 2. Settings of an older installation and an address that name outputs, before and during a run whose thermostat calls.
mock.config.bindings = BINDINGS;
Object.assign(mock.config, { heatRelay: 'bo.401', coolRelay: 'bo.402' });
await page.goto(`${address}?heatRelay=bo.401&coolRelay=u-cool&zoneTemp=LATE%20POINT&control=bacnet&boptest=http://127.0.0.1:9`);
await id('workspace').waitFor();
await pressAll('old settings');
await id('tab-live').click();
// Pressing everything also chose the fast clock, which ends a day in seconds. This run has to be there until it is stopped.
await id('clock-live').click();
ok(await id('clock-live').getAttribute('aria-pressed') === 'true', 'the live clock is not chosen');
const had = await runs('before the start');
await id('start').click();
await id('stop').waitFor({ timeout: 60000 });
ours = (await runs('started')).id;
ok(ours && ours !== had.id, 'no new run on the server');
await page.waitForFunction(() => /Simulation only/.test(document.querySelector('[data-testid=mode]')?.innerText ?? ''), null, { timeout: 60000 });
await works('running');
await pressAll('running');
quiet('running with old settings');

// 3. The network goes away and comes back, the page is loaded again, control is taken again, a second page opens.
await context.setOffline(true);
await page.waitForTimeout(6000);
await context.setOffline(false);
await page.waitForTimeout(6000);
quiet('network away and back');
await works('network away and back');
await page.reload();
await id('resume').waitFor();
await id('resume').click();
await page.waitForTimeout(3000);
const second = await context.newPage();
await second.goto(address);
await second.getByTestId('workspace').waitFor();
await second.close({ runBeforeUnload: true });
quiet('loaded again, resumed, second page');
await works('loaded again, resumed, second page');
await pressAll('resumed');
await id('tab-live').click();
await works('right before the stop');
await id('stop').click();
await id('start').waitFor();
const stopped = await runs('stopped');
ok(stopped.id === ours && stopped.status === 'stopped' && stopped.step < stopped.last && !stopped.reason && !/100 % · done/.test(await page.locator('body').innerText()), `after the stop the run is ${stopped.status} at step ${stopped.step} of ${stopped.last} (${stopped.reason ?? 'no reason given'})`);
ok(stopped.count === (had.count ?? 0) + 1, `${stopped.count - (had.count ?? 0)} runs were added`);

// A day of the fast clock that ends by itself is another thing than a stop.
await id('clock-fast').click();
await id('start').click();
await page.waitForFunction(() => /100 % · done/.test(document.body.innerText), null, { timeout: 90000 });
await id('start').waitFor();
// The server calls every end "stopped". The last step tells the end of the day from a stop, and a reason would be a fault or an idle run.
const done = await runs('a day that ended by itself');
ok(done.id !== ours && done.status === 'stopped' && done.finished === true && done.step === done.last && !done.reason, `the day of the fast clock is ${done.status} at step ${done.step} of ${done.last} (${done.reason ?? 'no reason given'})`);
quiet('stopped, and a day that ended by itself');
await context.close(); // the browser is gone; the edge service goes on
await minute();
quiet('stopped and closed');

// 4. Phones.
mock.config.bindings = own.bindings;
const looked = await checkPhones(browser, address, (where, problem) => ok(false, `${where}: ${problem}`), { shots });
ok(looked === 9, `looked at ${looked} phone pages`);
quiet('phones');
ok(nf.commands.size === 0 && [...nf.arrays.values()].every((a) => a.every((v) => v === null)), 'an output is commanded');
await browser.close();
mock.close();
writeFileSync(path.join(shots, 'runs.json'), JSON.stringify(trace, null, 1) + '\n');
console.log(`${checks} checks, ${problems.length} problems, ${commands().length} commands`);
process.exit(problems.length ? 1 : 0);
