// Lesson 10 control bar (look from twin_ui.js, shared with Lesson 9): the browser talks only to the Normal Framework API (same origin as this page).
// Commands trigger the boptest-twin hook; NF's hook calls BOPTEST. Live playback steps the model on a timer.
const TWIN_APP = 'boptest-twin';
const TWIN_HOOK = `/api/v1/apps/${TWIN_APP}/hooks/${TWIN_APP}`;
// Everything else is an end: STATE_SUCCESS, STATE_ERROR when the hook threw, and so on.
const TWIN_ACTIVE = ['STATE_ENQUEUED', 'STATE_SCHEDULED', 'STATE_RUNNING', 'STATE_UNSPECIFIED', 'STATE_UNKNOWN'];
const isFinal = (run) => Boolean(run.state) && !TWIN_ACTIVE.includes(run.state);

/** The run with this pid, or (when the trigger gave no pid) the run that carries our request id. Never just the newest. */
async function findRun(getJson, pid, requestId, { pageSize = 5, maxPages = 8, results = false } = {}) {
  let first = null;
  for (let page = 0; page < maxPages; page++) {
    const body = await getJson(`${TWIN_HOOK}/runs?${results ? 'include_results=true&include_logs=true&' : ''}page_size=${pageSize}&page_offset=${page * pageSize}`);
    const runs = body.runs || [];
    const key = runs.length ? JSON.stringify([runs[0].pid, runs[0].args, runs[0].results]) : null;
    if (page && key === first) return null; // the server ignored the offset
    if (!page) first = key;
    const hit = runs.find((r) => (pid ? String(r.pid) === pid
      : JSON.stringify([r.args, r.results, r.result, r.error]).includes(requestId)));
    if (hit) return hit;
    if (runs.length < pageSize) return null;
  }
  return null;
}

/**
 * What the hook answered, or null when the run does not carry it (yet). Normal Framework keeps returnValue empty,
 * so the hook logs its answer as events: {twin_answer, part, parts, data}. Error text is accepted from the places
 * where a run can carry it: the group's error, the run's results, result, error or message.
 */
function answerOf(run) {
  const parse = (x) => { if (typeof x !== 'string') return x; try { return JSON.parse(x); } catch (e) { return x; } };
  const map = run.results && typeof run.results === 'object' ? Object.values(run.results) : [];
  const groups = map.filter((g) => g && typeof g === 'object' && ('events' in g || 'returnValue' in g));
  const parts = groups.flatMap((g) => g.events || []).map((e) => parse(e && e.message)).filter((p) => p && p.twin_answer !== undefined);
  if (parts.length && new Set(parts.map((p) => p.part)).size === parts[0].parts) {
    return parse(parts.sort((a, b) => a.part - b.part).map((p) => p.data).join(''));
  }
  const said = groups.map((g) => g.returnValue || (g.error && (g.error.message || g.error))).find(Boolean);
  const flat = typeof run.results === 'string' || (map.length && !groups.length) ? run.results : null;
  return parse(said || flat || run.result || run.error || run.message || null);
}

/**
 * Start the hook once and wait for that run. ok is false when it failed or when its outcome is unknown.
 * If the trigger itself fails (5xx, network), the run may still exist, so look for it a few times and then give up.
 */
async function runHookOnce(args, { post, getJson, wait, tries = 900 }) {
  const requestId = globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2);
  const text = Object.fromEntries(Object.entries({ ...args, request_id: requestId }).map(([k, v]) => [k, String(v)])); // NF args are strings
  let trigger = {};
  let failed = null;
  try {
    trigger = await post(TWIN_HOOK, text);
  } catch (e) {
    if (e.refused) return { ok: false, state: 'trigger refused', error: String(e.message) };
    failed = String(e.message || e);
  }
  const pid = String((trigger && trigger.pid) || '');
  let late = 0;
  for (let i = 0; i < tries; i++) {
    await wait(1000);
    const seen = await findRun(getJson, pid, requestId).catch(() => null);
    if (seen) failed = null;
    if (failed && i >= 4) return { ok: false, state: 'trigger failed', error: failed };
    if (!seen || !isFinal(seen)) continue;
    const run = await findRun(getJson, pid, requestId, { results: true }).catch(() => null);
    const result = run && answerOf(run);
    if (!result && ++late < 5) continue; // log events can arrive a little after the final state
    if (!result && seen.state === 'STATE_SUCCESS') return { ok: false, state: 'no answer', error: 'the run finished but its log has no answer' };
    return { ok: seen.state === 'STATE_SUCCESS', state: seen.state, result: result && result.ok === false && result.error ? result.error : result };
  }
  return { ok: false, state: 'outcome unknown', error: 'no finished run for this request' };
}

if (typeof module !== 'undefined') module.exports = { findRun, runHookOnce, answerOf };

if (typeof document !== 'undefined') (function () {
  const params = new URLSearchParams(location.search);
  const BOPTEST_URL = params.get('boptest') || localStorage.getItem('boptest_url') || '';

  TwinUi.mount({
    lesson: 'Lesson 10 · Normal Framework app on the Pi',
    source: 'BOPTEST via Normal Framework',
    pageTitle: 'BOPTEST digital twin · Lesson 10',
    ids: { badge: 'tw-badge', readout: 'tw-readout' },
    controls: [
      '<select id="tw-mode"><option value="cdl">CDL thermostat</option><option value="baseline">BOPTEST baseline</option><option value="setback">Setback 16 C</option></select>',
      '<button id="tw-start" class="primary">Start peak heat day</button>',
      '<button id="tw-play">Live play</button>',
      '<button id="tw-step">Step</button>',
      '<button id="tw-release">Release to baseline</button>',
      '<button id="tw-stop" class="danger">Stop</button>',
      '<label>Heat SP <input id="tw-sp" type="number" step="0.5" value="21"></label>',
      '<button id="tw-sp-write">Write SP</button>',
    ].join(''),
    note: 'Data: BOPTEST bestest_hydronic_heat_pump through Normal Framework, not EnergyPlus. The house is the Lesson 1 geometry, for display only. ' +
      'Temperatures in °C (°F beside them); the Unity dashboard keeps its own °C/°F button.',
  });

  let playing = false;
  const owner = localStorage.getItem('twin_owner') || 'web-' + Math.random().toString(36).slice(2, 10);
  localStorage.setItem('twin_owner', owner); // this browser owns the session it starts
  let queue = Promise.resolve(); // one action at a time; Stop waits for a step that is under way

  async function getJson(url) {
    const r = await fetch(url, { cache: 'no-store' });
    TwinPoints.noteDate(r);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  async function post(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.status >= 400 && r.status < 500) throw Object.assign(new Error('hook HTTP ' + r.status), { refused: true });
    if (!r.ok) throw new Error('hook HTTP ' + r.status);
    return r.json();
  }

  function trigger(args) {
    const badge = document.getElementById('tw-badge');
    const wait = (ms) => new Promise((res) => setTimeout(res, ms));
    const job = queue.then(async () => {
      badge.textContent = args.action + '...';
      const steps = args.action === 'step' || args.action === 'start';
      if (steps) TwinPoints.stepRequested();
      const out = await runHookOnce({ ...args, owner }, { post, getJson, wait }).finally(TwinPoints.stepDone);
      if (out.ok) remember(out.result);
      badge.textContent = out.ok ? ((out.result && out.result.status) || 'ok') : out.state;
      badge.title = out.ok ? '' : String(out.error || (typeof out.result === 'string' ? out.result : ''));
      return out;
    });
    queue = job.catch(() => {});
    return job;
  }

  let binding = null;
  let last = null;
  try { binding = JSON.parse(localStorage.getItem('twin_binding') || 'null'); } catch (e) { /* start without one */ }

  /** Keep the UUIDs that the hook wrote to, so that a point with the same name elsewhere is never shown here. */
  function remember(result) {
    const pub = result && result.publication;
    if (!pub || !pub.complete || pub.kind !== 'sample' || pub.acknowledged.some((a) => !a.uuid)) return;
    binding = { site: pub.site, equipment: pub.equipment, points: Object.fromEntries(pub.acknowledged.map((a) => [a.label, a.uuid])) };
    localStorage.setItem('twin_binding', JSON.stringify(binding));
  }

  async function refreshPoints(fresh = true) {
    if (binding) window.TwinBinding = binding; // the in-page bridge reads this (or localStorage twin_binding)
    let selected = null;
    try { selected = TwinPoints.select(await TwinPoints.readShared(getJson, fresh), binding); } catch (e) { /* view() reports the lost source */ }
    const v = last = TwinPoints.view(selected, TwinPoints.now(), last);
    const show = (label, scale, digits) => {
      const s = v.signals[label];
      if (!s || s.value === null) return 'unavailable';
      return (s.value * scale).toFixed(digits) + (s.status === 'stale' ? ' (stale ' + s.age_s + ' s)' : '');
    };
    const heat = v.signals.bop_cdl_heating;
    const lead = { stale: 'STALE, last good ' + v.age_s + ' s ago: ' + v.reason, stopped: 'stopped, last sample ' + v.age_s + ' s ago',
      paused: 'paused, last sample ' + v.age_s + ' s ago', simulated: 'simulated' }[v.status];
    document.getElementById('tw-readout').textContent = v.status === 'unavailable' ? 'no data: ' + v.reason :
      lead + ' | ' +
      't ' + show('bop_sim_time_h', 1, 2) + ' h | zone ' + show('bop_zone_temp_c', 1, 1) + ' C | outdoor ' + show('bop_outdoor_temp_c', 1, 1) +
      ' C | HP ' + show('bop_hp_power_w', 0.001, 2) + ' kW | CDL heat ' + (heat && heat.value !== null ? (heat.value ? 'ON' : 'OFF') : 'unavailable') +
      ' | cooling unsupported';
    const badge = document.getElementById('tw-badge');
    if (!/\.\.\.$/.test(badge.textContent)) TwinUi.setBadge('tw-badge', badge.textContent,
      { simulated: 'ok', paused: 'warn', stopped: '', stale: 'bad', unavailable: '' }[v.status] || '');
    const num = (label) => { const x = v.signals[label]; return x && x.value !== null ? x.value : null; };
    const zone = v.status === 'unavailable' ? null : num('bop_zone_temp_c');
    const zsig = v.signals.bop_zone_temp_c;
    twinNow = { c: zone, status: v.status };
    TwinUi.setTwin({ c: zone, f: true, status: { simulated: 'ok', paused: 'warn', stopped: 'warn', stale: 'bad' }[v.status] || '',
      detail: zone === null ? (v.reason || 'no sample') : v.status + (zsig && zsig.age_s !== null && zsig.age_s !== undefined ? ' · sample ' + zsig.age_s + ' s ago' : '') +
        (num('bop_sim_time_h') !== null ? ' · t ' + num('bop_sim_time_h').toFixed(2) + ' h' : '') });
    TwinUi.setSide(num('bop_heat_setpoint_c') !== null ? num('bop_heat_setpoint_c') : num('bop_setpoint_c'),
      num('bop_mode') !== null ? 'mode ' + ({ 0: 'baseline', 1: 'CDL', 2: 'setback' }[num('bop_mode')] || num('bop_mode')) : '',
      v.status === 'unavailable' ? null : num('bop_outdoor_temp_c'),
      (num('bop_hp_power_w') !== null ? 'HP ' + (num('bop_hp_power_w') / 1000).toFixed(2) + ' kW · ' : '') +
        'CDL heat ' + (heat && heat.value !== null ? (heat.value ? 'ON' : 'OFF') : 'n/a'));
    showCompare();
  }

  document.getElementById('tw-start').onclick = () => {
    const url = BOPTEST_URL || prompt('BOPTEST URL, e.g. http://192.168.1.50:5000', 'http://127.0.0.1:5000');
    if (!url) return;
    localStorage.setItem('boptest_url', url);
    const args = { action: 'start', boptest_url: url, mode: document.getElementById('tw-mode').value,
      heat_sp_c: document.getElementById('tw-sp').value };
    trigger(args).then((out) => {
      const busy = !out.ok && /another owner/.test(String(out.result || ''));
      if (busy && confirm('Another user or test owns the running BOPTEST session. Stop it and start yours?')) return trigger({ ...args, takeover: true });
      return out;
    }).then(() => refreshPoints());
  };
  document.getElementById('tw-step').onclick = () => trigger({ action: 'step' }).then(() => refreshPoints());
  document.getElementById('tw-release').onclick = () => trigger({ action: 'release' }).then(() => refreshPoints());
  document.getElementById('tw-stop').onclick = () => { playing = false; trigger({ action: 'stop' }).then(() => refreshPoints()); };
  document.getElementById('tw-sp-write').onclick = () => trigger({ action: 'setpoint', heat_sp_c: document.getElementById('tw-sp').value });
  document.getElementById('tw-play').onclick = async () => {
    const button = document.getElementById('tw-play');
    playing = !playing;
    button.textContent = playing ? 'Pause live' : 'Live play';
    while (playing) {
      const out = await trigger({ action: 'step' });
      if (!out.ok) { playing = false; button.textContent = 'Live play'; } // never repeat a step that failed or is unknown
      await refreshPoints().catch(() => {});
      await new Promise((r) => setTimeout(r, 500));
    }
  };

  // ---- bench sensor (live zone temperature of the bench controller, read from the same Normal Framework API)
  // Configured at run time only, so no site point name is stored in the repository:
  //   ?bench=<point name>[&bench_unit=F|C][&bench_layer=default]   or   window.TWIN_BENCH = { name, unit, layer }
  const benchCfg = (() => {
    const cfg = (typeof window !== 'undefined' && window.TWIN_BENCH) || {};
    const name = params.get('bench') || cfg.name || '';
    return { name, unit: (params.get('bench_unit') || cfg.unit || '').toUpperCase(), layer: params.get('bench_layer') || cfg.layer || 'default' };
  })();
  const BENCH_STALE_S = 300; // the bench controller is polled about once a minute
  let benchNow = { configured: Boolean(benchCfg.name), c: null };
  let twinNow = { c: null, status: 'unavailable' };

  function showCompare() {
    const b = benchNow;
    TwinUi.setBench(b);
    const twinOk = twinNow.c !== null && twinNow.status !== 'stale';
    TwinUi.setDelta(b.c, twinOk ? twinNow.c : null, !b.configured ? 'No live bench sensor configured'
      : b.c === null ? 'bench sensor unavailable' : !twinOk ? 'twin sample not current' : 'bench minus twin');
  }

  async function refreshBench() {
    if (!benchCfg.name) { benchNow = { configured: false, c: null }; return showCompare(); }
    try {
      const q = '/api/v1/point/points?page_size=500' + (benchCfg.layer ? '&layer=' + encodeURIComponent(benchCfg.layer) : '');
      const pts = ((await getJson(q)).points || []).filter((p) => p.name === benchCfg.name);
      if (pts.length !== 1) throw new Error(pts.length ? 'more than one point named ' + benchCfg.name : 'no point named ' + benchCfg.name);
      const p = pts[0];
      const lv = p.latestValue || {};
      const raw = ['double', 'real', 'int', 'value'].map((k) => lv[k]).find((x) => x !== undefined && x !== null && x !== '');
      const value = Number(raw);
      const at = Date.parse(lv.ts);
      if (raw === undefined || !Number.isFinite(value) || !Number.isFinite(at)) throw new Error('no value yet');
      const unit = benchCfg.unit || (/FAHR/.test(String(p.units)) ? 'F' : 'C');
      const age = Math.max(0, Math.round((TwinPoints.now() - at) / 1000));
      const stale = age > BENCH_STALE_S;
      benchNow = { configured: true, c: unit === 'F' ? TwinUi.fToC(value) : value, f: unit === 'F' ? value : TwinUi.cToF(value),
        status: stale ? 'warn' : 'ok', detail: benchCfg.name + ' · ' + (stale ? 'stale, ' : 'updated ') + age + ' s ago' };
    } catch (e) {
      benchNow = { configured: true, c: null, detail: 'unavailable: ' + e.message };
    }
    showCompare();
  }
  refreshPoints().catch(() => {});
  setInterval(() => refreshPoints(false).catch(() => {}), 5000);
  refreshBench().catch(() => {});
  setInterval(() => refreshBench().catch(() => {}), 10000);
})();
