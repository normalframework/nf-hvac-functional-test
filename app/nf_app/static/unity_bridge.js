// Lesson 10 in-page bridge: lets the unchanged Lesson 5 Unity WebGL viewer run from Normal Framework.
//
// The Unity player polls "api/live" next to its index.html and expects the Lesson 5 Flask JSON.
// Normal Framework only serves static files there, so this script wraps window.fetch (and XMLHttpRequest)
// in the page and answers those requests itself by reading the boptest-twin virtual points from the NF API
// (same origin) and mapping them to that JSON. It also decompresses Unity's .gz build files if the static
// server sends them without Content-Encoding: gzip.
//
// It runs in the page itself, so no service worker is needed: plain http://<host>:8090 works like
// localhost or HTTPS. Load it (after twin_points.js) before webgl.loader.js, because a deferred script
// would run after the loader has already started fetching the .gz build files.
//
// The player has no field for "no data": it would draw a missing number as 0. So when the zone or outdoor
// temperature is missing or stale, msg is null, the player keeps its last frame, and the control bar says
// how old that frame is. "telemetry" always carries the raw signed values with their status.
'use strict';

const Points = typeof TwinPoints !== 'undefined' ? TwinPoints : require('./twin_points.js');

const bridge = { seq: 0, shown: null, last: null, binding: null };

function clock(hours) {
  const s = Math.round(hours * 3600);
  let day = Math.floor(s / 86400) % 365;
  const rest = s % 86400;
  const months = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let m = 0;
  while (day >= months[m]) { day -= months[m]; m += 1; }
  return { month: m + 1, day: day + 1, hour: Math.floor(rest / 3600), minute: Math.floor((rest % 3600) / 60) };
}

/** Lesson 5 live message, or null when the player would have to invent a number. */
function liveMsg(v) {
  const get = (label) => Points.usable(v, label);
  const [zone, outdoor, time, step, heat] = ['bop_zone_temp_c', 'bop_outdoor_temp_c', 'bop_sim_time_h', 'bop_step_s', 'bop_floor_heat_w'].map(get);
  if ([zone, outdoor, time, step].includes(null) || step <= 0) return null;
  const c = clock(time);
  const pad = (n) => String(n).padStart(2, '0');
  const call = (label) => { const x = get(label); return x === null ? '' : x ? 'ON' : 'OFF'; };
  return {
    time: 'BOPTEST via NF ' + pad(c.month) + '-' + pad(c.day) + ' ' + pad(c.hour) + ':' + pad(c.minute),
    outdoor, names: ['ZONE ONE'], temps: [zone], surfNames: [], surfTemps: [], ...c, stepsPerHour: Math.round(3600 / step),
    // Without a heat reading the zone is left out of the load list, which the player shows as unknown.
    // The player wants a cooling number next to every heating number; telemetry.cooling says what it means.
    hvacNames: heat === null ? [] : ['ZONE ONE'], heatW: heat === null ? [] : [heat], coolW: heat === null ? [] : [0],
    cdlHeating: call('bop_cdl_heating'), cdlCooling: call('bop_cdl_cooling'), source: 'boptest',
  };
}

async function livePoll(getJson, at, read = Points.readAll) {
  let selected = null;
  let error = null;
  try { selected = Points.select(await read(getJson), binding()); } catch (e) { error = String(e && e.message ? e.message : e); }
  const now = at === undefined ? Points.now() : at; // after the read, which carries the host clock
  const v = Points.view(selected, now, bridge.last);
  bridge.last = v;
  const msg = liveMsg(v);
  if (msg && bridge.shown !== v.at) { bridge.seq += 1; bridge.shown = v.at; }
  return {
    // The player knows idle, running, finished and failed; a paused session is still running for it.
    status: error ? 'failed' : v.status === 'paused' ? 'running' : v.status === 'stopped' ? 'idle'
      : v.status !== 'simulated' ? v.status : v.running ? 'running' : 'idle',
    source: 'boptest', seq: bridge.seq, msg, error,
    telemetry: {
      status: v.status, reason: v.reason, sample_id: v.sample_id, last_good_age_s: v.age_s,
      ingested_utc: v.at === null ? null : new Date(v.at).toISOString(), field_observed_utc: null, signals: v.signals,
      cooling: { value: null, status: 'unsupported', note: 'this plant has no cooling; not a measured zero' },
    },
  };
}

/** The control bar keeps the UUIDs that the hook reported for this site and equipment in localStorage. */
function binding() {
  if (bridge.binding) return bridge.binding; // tests pin a binding here
  try {
    if (typeof window !== 'undefined' && window.TwinBinding) return window.TwinBinding;
    return typeof localStorage !== 'undefined' ? JSON.parse(localStorage.getItem('twin_binding') || 'null') : null;
  } catch (e) {
    return null;
  }
}

// The player GETs api/live and, when its Live box is ticked or cleared, POSTs api/live/start or /stop. Both
// answer with the current state only: the session is started and stopped with the buttons of the bar.
const isLive = (method, path) => (method === 'GET' ? /\/api\/live$/ : method === 'POST' ? /\/api\/live\/(start|stop)$/ : /$^/).test(path);
const GZ = /\/Build\/[^/]+\.gz$/;
const pathOf = (url, base) => { try { return new URL(String(url), base).pathname; } catch (e) { return ''; } };

// The Lesson 5 player was built with Unity's default "insecure HTTP not allowed", so on http://<LAN address> it
// refuses its own requests before they reach the browser. The proper fix is a player setting and a new Unity build.
// Until then the player is given https names for this one origin, and the fetch wrapper turns them back into the
// page's own http address. Nothing is encrypted by this: the traffic is the same plain HTTP as the page itself.
const isLoopback = (host) => host === 'localhost' || host === '[::1]' || host.startsWith('127.');
function unityUrl(url, page) {
  const p = new URL(page);
  const u = new URL(String(url), page);
  return p.protocol === 'http:' && !isLoopback(p.hostname) && u.origin === p.origin ? 'https:' + u.href.slice(5) : String(url);
}
function realUrl(url, page) {
  const p = new URL(page);
  const alias = 'https://' + p.host + '/';
  return p.protocol === 'http:' && String(url).startsWith(alias) ? p.origin + '/' + String(url).slice(alias.length) : null;
}

async function gz(response, pathname) {
  if (!response.ok || response.headers.get('Content-Encoding')) return response;
  const bytes = new Uint8Array(await response.clone().arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return response; // already decompressed by the server or browser
  let plain;
  try {
    plain = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  } catch (e) {
    throw new Error(pathname + ' is damaged or incomplete (' + bytes.length + ' bytes); run deploy_nf.py again');
  }
  const type = pathname.endsWith('.wasm.gz') ? 'application/wasm' : pathname.endsWith('.js.gz') ? 'application/javascript' : 'application/octet-stream';
  return new Response(plain, { headers: { 'Content-Type': type } });
}

/** Wrap window.fetch: answer api/live from the NF points, decompress Build/*.gz when needed, pass the rest on. */
function installFetch(win, getJson, read) {
  const nativeFetch = win.fetch.bind(win);
  const base = () => (win.location && win.location.href) || 'http://localhost/';
  win.fetch = async function (input, init) {
    const url = typeof input === 'string' || input instanceof URL ? input : input && input.url;
    const path = pathOf(url, base());
    const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    if (isLive(method, path)) {
      return new Response(JSON.stringify(await livePoll(getJson, undefined, read)),
        { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }
    const real = typeof input === 'string' || input instanceof URL ? realUrl(input, base()) : null;
    const response = await nativeFetch(real || input, init);
    return method === 'GET' && GZ.test(path) ? gz(response, path) : response;
  };
  return nativeFetch;
}

/** Small XMLHttpRequest guard for api/live, in case a Unity build calls it through XHR instead of fetch. */
function installXhr(win, getJson, read) {
  const XHR = win.XMLHttpRequest;
  if (!XHR) return;
  const open = XHR.prototype.open;
  const send = XHR.prototype.send;
  XHR.prototype.open = function (method, url, ...rest) {
    this.__twinLive = isLive(String(method).toUpperCase(), pathOf(url, win.location.href));
    this.__twinType = rest.length ? rest[0] : true;
    return this.__twinLive && this.__twinType === false ? open.call(this, method, url, true, ...rest.slice(1))
      : open.call(this, method, url, ...rest);
  };
  XHR.prototype.send = function (body) {
    if (!this.__twinLive) return send.call(this, body);
    const xhr = this;
    livePoll(getJson, undefined, read).then((payload) => {
      const text = JSON.stringify(payload);
      const type = xhr.responseType || '';
      const value = type === 'json' ? payload : type === 'arraybuffer' ? new TextEncoder().encode(text).buffer
        : type === 'blob' ? new Blob([text], { type: 'application/json' }) : text;
      const set = (k, v) => Object.defineProperty(xhr, k, { configurable: true, get: () => v });
      set('readyState', 4); set('status', 200); set('statusText', 'OK'); set('responseText', text); set('response', value);
      set('responseURL', String(xhr.responseURL || ''));
      xhr.getResponseHeader = (name) => (/^content-type$/i.test(name) ? 'application/json' : null);
      xhr.getAllResponseHeaders = () => 'content-type: application/json\r\n';
      for (const name of ['readystatechange', 'load', 'loadend']) xhr.dispatchEvent(new win.Event(name));
    });
  };
}

/** A service worker left over from the earlier Lesson 10 build would keep answering; remove it. */
function dropOldWorker(win) {
  const sw = win.navigator && win.navigator.serviceWorker;
  if (!sw || !sw.getRegistrations) return;
  sw.getRegistrations().then((regs) => regs.forEach((r) => {
    const script = (r.active || r.waiting || r.installing || {}).scriptURL || '';
    if (script.endsWith('/unity_bridge_sw.js')) r.unregister();
  })).catch(() => {});
}

if (typeof window !== 'undefined' && typeof window.fetch === 'function' && typeof document !== 'undefined') {
  const getJson = async (url) => {
    const r = await window.fetch(url, { cache: 'no-store' }); // our own /api/v1 calls pass straight through
    Points.noteDate(r);
    if (!r.ok) throw new Error('NF points HTTP ' + r.status);
    return r.json();
  };
  window.TwinUnityUrl = (url) => unityUrl(url, window.location.href); // used by the packaged index.html and framework
  installFetch(window, getJson, Points.readShared);
  installXhr(window, getJson, Points.readShared);
  dropOldWorker(window);
}

if (typeof module !== 'undefined') module.exports = { livePoll, liveMsg, bridge, binding, installFetch, installXhr, gz, dropOldWorker, unityUrl, realUrl };
