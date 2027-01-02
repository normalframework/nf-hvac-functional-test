// The link to the EnergyPlus server: readings go out, predictions come back. Bench mode uses it to run the simulated house.
'use strict';

const cdl = require('../controller/thermostat_core.js');

const MOST_IN_ONE = 1000; // readings that the twin server takes in one request, MAX_POLL_ROWS in twin_server/inbox.py; a test compares them
const PUSH_MS = 20000; // of a minute, for sending what waits

/** The address of a twin server, or an error. A query, a login or a path into an API could lead a request of this hook to something else, also on this platform. */
function twinAddress(given) {
  const text = String(given || '').trim().replace(/\/+$/, '');
  let url = null;
  try { url = new URL(text); } catch { /* said below */ }
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error('twin_url is required, e.g. http://192.168.1.50:5010');
  if (/[?#\\]/.test(text) || url.username || url.password || /^\/api(\/|$)/i.test(url.pathname) || /%2e|%2f/i.test(text)) throw new Error('twin_url must be the plain address of a twin server, e.g. http://192.168.1.50:5010');
  return text;
}

/** The name under which a service sends: always the same for the same reviewed points, so that the twin server can tell its readings from those of others. '' without a review. */
function senderOf(config) {
  const pins = [config.zone, ...(config.sensors || [])].map((b) => b && b.pin && b.pin.uuid).filter(Boolean).sort();
  return pins.length ? 'nf-edge-' + require('node:crypto').createHash('sha256').update(pins.join(' ')).digest('hex').slice(0, 16) : '';
}

/** The twin server: readings go out, the newest prediction and its score come back. */
function createTwin(fetcher, url, token, timeoutMs = 5000, now = () => Date.now(), sender = '', link = null) {
  let base = null; // looked at when it is used, so that a wrong address is a silent simulator and not a failed minute
  const call = async (method, path, body) => {
    base = base || twinAddress(url);
    const r = await fetcher(base + path, { method, redirect: 'error', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), 'X-Control-Owner': 'edge-service', 'Idempotency-Key': Date.now().toString(36) + Math.random().toString(36).slice(2) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const answer = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error('twin server: ' + (answer.detail || answer.error || 'HTTP ' + r.status)), { status: r.status });
    return answer;
  };
  let waiting = []; // what was not taken yet, at most an hour of it. A restart loses it
  let discarded = 0; // too old to wait any longer
  let rejected = 0; // refused by the twin server as it is, so it is not sent again
  const lost = () => ({ ...(discarded ? { discarded } : {}), ...(rejected ? { rejected } : {}) });
  /** The first time, this device switches its link on with the points of its building file. A link that somebody stopped or replaced is left alone. */
  async function begin() {
    const is = link && await call('GET', '/api/live');
    if (!is || is.on || is.model) return false;
    await call('POST', '/api/live/start', { header: link, replaces: '', by: sender || 'edge device' });
    return true;
  }
  return {
    call,
    /** What EnergyPlus says to the newest minute, by point, or null while it says nothing. `at` is the minute that it is for, on the clock of this
     *  device: a server that answers while its simulation stands still gives old values, and the page has to see that they are old.
     *  A link of another building, or one that does not name the same building, says nothing about this one. */
    answers: async () => {
      const got = await call('GET', '/api/live/latest');
      const values = Object.fromEntries((got.points || []).filter((p) => typeof p.simulated === 'number' && Number.isFinite(p.simulated)).map((p) => [p.point, p.simulated]));
      const age = got.simulated_age_s, mine = (link && link.building) || '';
      return got.session && (got.building || '') === mine && Number.isFinite(age) && Object.keys(values).length ? { at: Math.round(now() - age * 1000), values } : null;
    },
    /** What became of the readings. `sent` was delivered, and that proves nothing: `accepted` and `duplicates` are in the live link, the others are
     *  not. `usable` is counted by the twin server: what it refused or marked before is none, however often it is sent. ok is true only when something is.
     *  `rooms`: how many room temperatures of this service the link has taken, `session` which link that is, and `sender` the name of this service there. */
    push: async (readings) => {
      const left_out = { ...(readings.web_weather ? { web_weather: readings.web_weather } : {}), ...(readings.left_out && readings.left_out.length ? { left_out: readings.left_out } : {}) };
      const all = [...waiting, ...readings];
      waiting = all.slice(-Math.max(600, readings.length * 60));
      discarded += all.length - waiting.length;
      if (!waiting.length) return { sent: 0, ...left_out };
      const began = now();
      let sent = 0;
      let began_link = false;
      let live = null;
      let session = null;
      const counts = { accepted: 0, duplicates: 0, refused: 0, marked: 0, unknown: 0 };
      let usable = 0;
      const strange = new Set();
      const taken = new Set();
      while (waiting.length && (!sent || now() - began < PUSH_MS)) { // oldest first, one accepted batch after the other
        const sending = waiting.slice(0, MOST_IN_ONE);
        try {
          const got = await call('POST', '/api/live/readings', { readings: sending, sent_at: new Date().toISOString(), ...(sender ? { sender } : {}), ...(link && link.building ? { building: link.building } : {}) });
          live = got.live || null;
          if ((got.session || null) !== session) taken.clear();
          session = got.session || null;
          for (const k of Object.keys(counts)) counts[k] += Number(got[k === 'accepted' ? 'new' : k]) || 0;
          usable += Number(got.usable) || 0;
          for (const p of got.unknown_points || []) strange.add(p);
          for (const p of got.taken_points || []) taken.add(p);
        } catch (e) {
          // 409: it answers and takes nothing now, or only its practice readings. That is no fault, and the readings wait as they do when it is gone.
          if (e.status === 409 && !began_link && (began_link = await begin().catch(() => false))) continue;
          if (e.status === 409) return { sent, waiting: waiting.length, live: null, ...counts, note: 'the twin server answers, and its live predictions are off or not for these readings (' + e.message + ')', ...lost(), ...left_out };
          if ([400, 413, 422].includes(e.status)) { rejected += sending.length; waiting = waiting.slice(sending.length); }
          throw Object.assign(e, { counts: { sent, ...counts, waiting: waiting.length, ...lost() } });
        }
        waiting = waiting.slice(sending.length);
        sent += sending.length;
      }
      const ok = usable > 0;
      const names = [...strange].slice(0, 10);
      return { sent, ...counts, ok, error: ok ? '' : 'the twin server took none of ' + sent + ' readings' + (names.length ? '. Its live link does not know ' + names.join(', ') : ''), rooms: (readings.rooms || []).filter((r) => taken.has(r)).length, session, ...(sender ? { sender } : {}),
        ...(names.length ? { unknown_points: names } : {}), waiting: waiting.length, live, ...lost(), ...left_out };
    },
  };
}

/** The simulated house of bench mode: a live run of the twin server that belongs to this service. */
function createBench(twin, clock, startAt = 'now') {
  return {
    async read(run) {
      let doc = run ? await twin.call('GET', '/api/runs/' + run.id).catch((e) => { if (e.status === 404) return null; throw e; }) : null;
      if (!doc || doc.finished || !['created', 'starting', 'ready', 'running'].includes(doc.status)) {
        doc = await twin.call('POST', '/api/runs', { controller_id: 'cdl_edge_hook', clock_mode: 'realtime', step_seconds: 60, duration_s: 86400, control_owner: 'edge-service', config: { start_at: startAt } });
        run = null;
      }
      const id = doc.run_id;
      const rows = await twin.call('GET', '/api/runs/' + id + '/values?source=engine');
      const zone = rows.find((r) => r.point_name === 'zone_temp_c');
      if (!zone) return { run: { id, step: null, at: null }, error: 'the simulated house is starting' };
      // A run that stands still gets old, like a sensor that stopped.
      const at = run && run.step === zone.step_index ? run.at : clock.now();
      return { run: { id, step: zone.step_index, at }, zone_c: zone.value, at };
    },
    async write(run, call, sp) {
      await twin.call('POST', '/api/runs/' + run.id + '/inputs', { inputs: cdl.commands({ heating: call.heat, cooling: call.cool }, sp.heat_c, sp.cool_c, 'auto') });
    },
  };
}

module.exports = { MOST_IN_ONE, createTwin, senderOf, createBench };
