// The packaged edge page and the engineering page in a real browser, against a made Normal Framework and real twin servers on loopback.
//   node scripts/check-edge.mjs <package folder> <twin server> <older twin server or -> <folder for pictures>
// It starts and stops runs on both servers. Never point it at a server you use. Every request to the platform is recorded: opening a page,
// reading the status and running the wiring check must send nothing but reads.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { checkPhones } from './layout.mjs';

const [folder, twin, older, shots] = process.argv.slice(2);
if (!shots) throw new Error('usage: check-edge.mjs <package folder> <twin server> <older twin server or -> <folder for pictures>');
mkdirSync(shots, { recursive: true });
const { createPage } = createRequire(import.meta.url)('../../../tests/js/edge_page_mock.js');
const args = process.env.BROWSER_GPU ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || undefined, args });
const problems = [];
let checks = 0;
let cut = ''; // the server that this check has cut off right now; its failed requests are wanted
const ok = (is, text) => { checks++; if (!is) { problems.push(text); console.log('PROBLEM', text); } };
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function open(address, size = WIDE, quiet = false) {
  const context = await browser.newContext({ viewport: size });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => ok(false, `exception: ${e.message}`));
  if (!quiet) page.on('console', (m) => { if (cut && m.text().includes('ERR_FAILED') && m.location().url.startsWith(cut)) return; if (m.type() === 'error' && !/readproperty/.test(m.location().url)) ok(false, `console: ${m.text()} ${m.location().url}`); });
  await page.goto(address);
  await page.getByTestId('workspace').waitFor();
  return page;
}
const id = (page, name) => page.getByTestId(name);
async function shot(page, name) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(wide <= 1, `${name}: the page is ${wide}px too wide`);
  const cut = await page.evaluate(() => [...document.querySelectorAll('.bar *, .ops-panel *, .ops-page *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && !e.closest('pre') && b.right > innerWidth + 1; }).map((e) => (e.textContent || '').slice(0, 40)).slice(0, 4));
  ok(!cut.length, `${name}: ends outside the window: ${cut.join(' | ')}`);
}

const mock = createPage(folder, { config: { twin } });
await mock.scenes.shadow();
const address = await mock.listen();
const isReal = (r) => !r.path.includes('/hooks/'); // hooks here steer the simulated house only
const quietAll = (name) => ok(mock.requests.length === 0, `${name}: sent ${mock.requests.map((r) => `${r.method} ${r.path}`).join(', ')}`);
const commands = () => mock.requests.filter((r) => isReal(r) && !r.path.endsWith('/point/data'));
const scene = async (name) => { await mock.scenes[name](); mock.requests.length = 0; mock.nf.log.length = 0; };
const pathOf = async (page, role) => ({ code: await id(page, `path-${role}`).getAttribute('data-code'), text: await id(page, `path-${role}`).innerText() });

// 1. Edge page with a remote simulation, nothing running.
for (const [size, name] of [[WIDE, 'desktop'], [PHONE, 'phone']]) {
  await scene('shadow');
  const page = await open(address, size);
  ok((await id(page, 'workspace').innerText()).includes('Edge · Live operations'), `${name}: no edge heading`);
  await id(page, 'mode').getByText('Page stopped, edge service in shadow mode').waitFor();
  ok(await id(page, 'engineering-link').getAttribute('href') === `${twin}/viewer/`, `${name}: no link to the engineering workspace`);
  ok(await id(page, 'tab-models').count() === 0, `${name}: engineering pages on the edge`);
  await page.waitForTimeout(3000);
  if (name === 'phone') await page.locator('[data-testid="status-panel"] > summary').click();
  await id(page, 'status-real').waitFor();
  ok(/68\.2/.test(await id(page, 'status-real').innerText()) && /sensor unit F\b/.test(await id(page, 'status-real').innerText()), `${name}: real sensor "${await id(page, 'status-real').innerText()}"`);
  await shot(page, `edge-stopped-${name}`);
  await id(page, 'tab-schematic').click();
  await id(page, 'status-panel').waitFor();
  await shot(page, `edge-schematic-${name}`);
  quietAll(`${name}: opening the page`);

  // 2. Wiring check in every state of the device. Only reads may leave the page.
  await id(page, 'tab-wiring').click();
  for (const [what, role, code] of [['shadow', 'heat', 'deadband'], ['cold', 'heat', 'shadow'], ['heating', 'heat', ''], ['higher', 'heat', 'higher_priority'], ['occupied', 'cool', 'no_run'], ['both', 'cool', 'no_run'], ['silent', 'heat', 'scheduler_silent'], ['twice', 'heat', 'no_run'], ['moved', 'heat', 'no_run'], ['unreviewed', 'heat', 'no_run'], ['offline', 'heat', 'no_run'], ['noarray', 'heat', 'no_run']]) {
    await scene(what);
    if (['heating', 'higher'].includes(what)) await page.waitForTimeout(1200); // the platform tells its time in whole seconds, so a read within the same second can not be put after the command
    if (['twice', 'moved', 'unreviewed'].includes(what)) { await page.reload(); await id(page, 'tab-wiring').click(); }
    await id(page, 'run-checks').click();
    await page.getByText(/^Everything below is as it was at/).waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-testid="run-checks"]').disabled);
    const got = await pathOf(page, role);
    ok(got.code === code, `${name} ${what}: first gate ${got.code}, expected ${code || 'none'}`);
    const steps = await id(page, `path-${role}`).locator('li').evaluateAll((all) => Object.fromEntries(all.map((e) => [e.querySelector('b').textContent, e.dataset.code])));
    const expected = { twice: ['Platform point', 'point_ambiguous'], moved: ['Device and object', 'wrong_device'], unreviewed: ['Device and object', 'not_approved'], offline: ['Priority array', 'communication'], noarray: ['Priority array', 'no_priority_array'], occupied: ['Priority array', 'slot_occupied'], both: ['Priority array', 'slot_occupied'], heating: ['Present value', 'reads_on'] }[what];
    if (expected) ok(steps[expected[0]] === expected[1], `${name} ${what}: ${expected[0]} says ${steps[expected[0]]}, expected ${expected[1]}`);
    ok(steps['Physical feedback'] === 'no_feedback', `${name} ${what}: physical feedback says ${steps['Physical feedback']}`);
    quietAll(`${name}: wiring check, ${what}`);
    if (['heating', 'higher', 'silent', 'both', 'unreviewed', 'twice'].includes(what)) await shot(page, `wiring-${what}-${name}`);
  }
  // The commissioning page around it: mode, evidence, made relay tests, and what stands before a real output.
  const stateOf = (what) => id(page, what).getAttribute('data-state');
  for (const [what, mode] of [['shadow', 'shadow'], ['bench', 'bench'], ['heating', 'field']]) {
    await scene(what);
    await page.reload();
    await id(page, 'tab-wiring').click();
    await page.waitForFunction((m) => document.querySelector('[data-testid="comm-modes"]')?.dataset.mode === m, mode, { timeout: 30000 });
    ok(await page.locator('.comm-modes [aria-current]').count() === 1, `${name}: ${what} marks one mode`);
    ok(await stateOf('tile-heartbeat') === 'ok' && await stateOf('tile-memory') === 'ok', `${name}: ${what} says heartbeat ${await stateOf('tile-heartbeat')}, memory ${await stateOf('tile-memory')}`);
    ok(await page.locator('[data-testid="chain-heat"] li').count() === 6, `${name}: ${what} shows the six links`);
    ok(await id(page, 'physical-test').isDisabled(), `${name}: ${what}: the real output can be pressed`);
    ok(await page.locator('[data-guard="build"]').getAttribute('data-state') === 'block', `${name}: ${what}: the build says that it has real outputs`);
    ok(await page.evaluate(() => { const m = document.querySelector('.comm'); return m.scrollWidth <= m.clientWidth + 1; }), `${name}: ${what}: the page is wider than the screen`);
    await shot(page, `commissioning-${what}-${name}`);
  }
  await id(page, 'simulate-heat').click();
  await page.getByText('Simulated, nothing was sent.').waitFor();
  await id(page, 'simulate-cool').click();
  await page.waitForFunction(() => /Cooling, .*every link followed/.test(document.querySelector('[data-testid=simulated]').innerText.replace(/\n/g, ' ')));
  ok(await page.locator('[data-guard="tests"]').getAttribute('data-state') === 'ok', `${name}: two passed tests are not counted`);
  await id(page, 'fault').selectOption('open_contact');
  await id(page, 'simulate-heat').click();
  await page.waitForFunction(() => document.querySelector('[data-testid=simulated]').dataset.passed === 'false');
  ok(/equipment gets no signal/.test(await id(page, 'simulated').innerText()), `${name}: an open contact is explained as ${await id(page, 'simulated').innerText()}`);
  ok(await id(page, 'physical-test').isDisabled(), `${name}: the real output test can be pressed`);
  await id(page, 'simulated').scrollIntoViewIfNeeded();
  await shot(page, `simulated-call-${name}`);
  quietAll(`${name}: simulated call`);
  await page.context().close();
}

// 3. A run from the edge page: simulation only, and after a reload the page watches and decides nothing.
{
  await scene('shadow');
  const page = await open(address);
  await id(page, 'start').click();
  await id(page, 'stop').waitFor({ timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('[data-testid=mode]')?.innerText !== 'Simulation starting', null, { timeout: 60000 }); // Stop is there from the start on
  ok(await id(page, 'mode').innerText() === 'Simulation only', `running unarmed says ${await id(page, 'mode').innerText()}`);
  await page.waitForFunction(() => !/no value/.test(document.querySelector('[data-testid="status-sim"]')?.textContent ?? 'no value'), null, { timeout: 90000 });
  await page.waitForTimeout(6000);
  await shot(page, 'edge-running');
  ok(commands().length === 0, `an unarmed run sent ${commands().map((r) => r.path).join(', ')}`);
  mock.requests.length = 0;
  await page.reload();
  await id(page, 'resume').waitFor();
  await page.waitForTimeout(8000);
  quietAll('a reload with a running simulation');
  await shot(page, 'edge-reloaded');
  await id(page, 'resume').click();
  await page.waitForTimeout(3000);
  ok(mock.requests.some((r) => r.path.endsWith('/hooks/eplus-twin')), 'Resume control did not reach the thermostat');

  // Armed on the double: one command name, and the edge service or a taken slot stops it.
  await id(page, 'tab-schematic').click();
  await id(page, 'relay-arm').click();
  await page.waitForTimeout(3000);
  ok(await id(page, 'mode').innerText() === 'Outputs armed', `armed says ${await id(page, 'mode').innerText()}`);
  await shot(page, 'edge-armed');
  const names = [...new Set(mock.requests.filter((r) => r.path === '/api/v2/command').map((r) => r.body.name))];
  ok(names.every((n) => n === 'eplus-twin-output'), `command names: ${names}`);
  await id(page, 'relay-release').click();
  await page.waitForTimeout(1500);
  ok(mock.nf.commands.size === 0, 'a command stayed after disarming');
  // Armed, and the simulation goes silent: the page must not say that the outputs do not depend on it, and disarming stays in reach.
  await id(page, 'relay-arm').click();
  await page.waitForTimeout(2000);
  const away = (u) => u.origin === new URL(twin).origin;
  cut = twin;
  await page.route(away, (r) => r.abort());
  await id(page, 'disarm-silent').waitFor({ timeout: 60000 });
  ok(await id(page, 'mode').innerText() === 'Outputs armed, simulation disconnected', `armed and silent says ${await id(page, 'mode').innerText()}`);
  ok(/armed/.test(await id(page, 'next-step').innerText()) && !/do not depend/.test(await id(page, 'next-step').innerText()), 'armed and silent: the notice is wrong');
  await shot(page, 'edge-armed-silent');
  await id(page, 'disarm-silent').click();
  await page.waitForTimeout(1500);
  ok(mock.nf.commands.size === 0, 'a command stayed after disarming a silent page');
  await page.unroute(away);
  await page.waitForTimeout(500);
  cut = '';
  await page.waitForFunction(() => !document.querySelector('[data-testid=mode]').textContent.includes('Disconnected'), null, { timeout: 60000 });
  await id(page, 'tab-schematic').click();
  await scene('occupied');
  await id(page, 'relay-arm').click();
  await page.getByText(/already commanded at priority 8/).first().waitFor();
  await shot(page, 'edge-arm-refused');
  ok(commands().length === 0, 'arming a taken output sent a command');
  await id(page, 'stop').click();
  await id(page, 'start').waitFor({ timeout: 60000 });
  await page.context().close();
}

// 4. The simulation is unreachable. The page says so, and the state of the outputs stays visible.
{
  await scene('shadow');
  mock.config.twin = 'http://127.0.0.1:9';
  const page = await open(address, WIDE, true);
  await id(page, 'unsupported').waitFor({ timeout: 40000 });
  ok(await id(page, 'mode').innerText() === 'Disconnected from the simulation', `disconnected says ${await id(page, 'mode').innerText()}`);
  ok(/The outputs of the building do not depend on it/.test(await id(page, 'next-step').innerText()), 'no next step while disconnected');
  ok(/shadow mode, last minute/.test(await id(page, 'status-edge').innerText()), 'the edge service is not shown while disconnected');
  await shot(page, 'edge-disconnected');
  quietAll('a disconnected page');
  await page.context().close();
  mock.config.twin = twin;
}

// 5. A package that was updated under an open browser.
{
  await scene('shadow');
  const context = await browser.newContext({ viewport: WIDE });
  const page = await context.newPage();
  await page.route('**/build.json', (r) => r.fulfill({ json: { build: 'newerbuild00' } }));
  await page.goto(address);
  await page.getByText(/the server now has build newerbuild00/).waitFor();
  await shot(page, 'edge-stale-assets');
  await context.close();
  const lost = await (await browser.newContext({ viewport: WIDE })).newPage();
  await lost.route('**/Commissioning-*.js', (r) => r.fulfill({ status: 404, body: '' }));
  await lost.goto(address);
  await id(lost, 'tab-wiring').click();
  await id(lost, 'page-failed').waitFor();
  await id(lost, 'tab-live').click();
  await id(lost, 'stage').waitFor();
  await lost.context().close();
}

// 6. Everything on one device.
{
  await scene('shadow');
  mock.config.combined = true;
  const page = await open(address);
  for (const t of ['models', 'gl14', 'heat', 'forecast', 'operator']) {
    await id(page, `tab-${t}`).click();
    await page.waitForTimeout(700);
    ok(await id(page, 'unsupported').count() + await id(page, 'page-failed').count() === 0, `combined: ${t} is closed`);
    ok(await id(page, 'relay-arm').count() === 0, `combined: ${t} has an output button`);
  }
  await id(page, 'tab-models').click();
  await shot(page, 'edge-combined');
  quietAll('the combined page');
  await page.context().close();
  mock.config.combined = false;
}

// 7. The engineering workspace on the twin server itself.
for (const [size, name] of [[WIDE, 'desktop'], [PHONE, 'phone']]) {
  const page = await open(`${twin}/viewer/`, size);
  ok((await id(page, 'workspace').innerText()).includes('Engineering · Simulation only'), `${name}: no engineering heading`);
  ok(await id(page, 'tab-models').getAttribute('aria-selected') === 'true', `${name}: models are not first`);
  ok(await id(page, 'tab-wiring').count() === 0, `${name}: wiring check without a device`);
  await shot(page, `engineering-${name}`);
  await id(page, 'tab-schematic').click();
  await page.waitForTimeout(500);
  ok(await id(page, 'relay-arm').count() === 0 && await id(page, 'owner').count() === 0, `${name}: the engineering page speaks of outputs`);
  await page.locator('[data-testid="status-panel"] > summary').click();
  await shot(page, `engineering-schematic-${name}`);
  await page.context().close();
}

// 8. The older server contract behind the new page: pages work or say what is missing, and nothing looks healthy that is not.
if (older && older !== '-') {
  await scene('shadow');
  mock.config.twin = older;
  mock.config.combined = true;
  const page = await open(address, WIDE, true);
  await id(page, 'next-step').waitFor();
  ok(/older than this page/.test(await id(page, 'next-step').innerText()), `older server: ${await id(page, 'next-step').innerText()}`);
  const states = {};
  for (const t of ['live', 'schematic', 'models', 'gl14', 'heat', 'forecast', 'operator']) {
    await id(page, `tab-${t}`).click();
    await page.waitForTimeout(900);
    states[t] = await id(page, 'unsupported').count() ? 'explained' : 'works';
    ok(await id(page, 'page-failed').count() === 0, `older server: ${t} failed`);
  }
  console.log('older server:', JSON.stringify(states));
  ok(states.gl14 === 'works' && states.models === 'works' && states.live === 'works', 'older server: a page that it can serve is closed');
  ok(states.forecast === 'explained' && states.operator === 'explained' && states.heat === 'explained', 'older server: a page that it can not serve is open');
  await shot(page, 'older-server-closed-page');
  await id(page, 'tab-live').click();
  await shot(page, 'older-server-live');
  quietAll('the older server');
  await page.context().close();
}
// 9. Every tab on phones of 390, 360 and 320 px: bounds, covered words, size for a finger, focus.
await scene('shadow');
Object.assign(mock.config, { twin, combined: false });
ok(await checkPhones(browser, address, (where, problem) => ok(false, `phone ${where}: ${problem}`), { shots }) === 9, 'not every phone page was looked at');
ok(await checkPhones(browser, `${twin}/viewer/`, (where, problem) => ok(false, `phone, engineering ${where}: ${problem}`)) >= 24, 'not every engineering page was looked at on a phone');
await browser.close();
mock.close();
console.log(problems.length ? `${problems.length} of ${checks} checks failed` : `all ${checks} checks passed`);
process.exit(problems.length ? 1 : 0);
