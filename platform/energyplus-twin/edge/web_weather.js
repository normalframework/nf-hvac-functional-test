// The outdoor weather from the web: temperature, humidity, sun and wind. EnergyPlus follows a building only with the weather of now, and what
// nobody gives it is a constant there: no sun, 50 % humidity and a light wind. A linked sensor always goes before the web.
//
// Taken over from the weather hook of the Open-FDD app (hooks/weather.js, MIT License, Copyright (c) 2026 Ben Bartling): Open-Meteo without a
// key, the order in which a location is looked for, and the off switch. Here it has no process of its own, writes no BACnet value and no point,
// and a value keeps the time for which the service gives it: an old value never looks new.
//
// It only runs after the thermostat has decided, and all of it together, platform calls included, has ALL_MS. What comes later is thrown away,
// and while a call hangs no second one is made. So an internet or a platform that is slow or gone delays no decision, not even the next one.
// Only the waiting is limited. A request to the platform that was made already is not called back: one that hung for long may still store its
// older record. This process goes by what it remembers; after a restart the older record counts until the next request, with its own time.
'use strict';

const Units = require('./units.js');

const KEY = 'energyplus-twin/edge/web-weather';
const EVERY_MS = 600000; // the service has a new value every 15 minutes
const AGAIN_MS = 120000; // after a failure
const OLD_MS = 3600000; // older than this it is not the weather of now
const WAIT_MS = 10000; // for the service, which can take several seconds
const ALL_MS = 12000; // for everything, of a minute in which the readings are sent afterwards
const STUCK_MS = 900000; // a call that hangs for so long never ends
const FROM = { settings: 'the settings', site: 'the site in Normal Framework', model: 'the building model' };
/** Under the names of the live link. The sun is the mean of the last 15 minutes: direct at a right angle to its rays, and diffuse on the ground. */
const FIELDS = {
  outdoor_temp: { name: 'temperature_2m' },
  outdoor_humidity: { name: 'relative_humidity_2m', unit: '%', low: 0, high: 100 },
  sun_direct: { name: 'direct_normal_irradiance', unit: 'W/m²', low: 0, high: 1400 },
  sun_diffuse: { name: 'diffuse_radiation', unit: 'W/m²', low: 0, high: 1400 },
  wind_speed: { name: 'wind_speed_10m', unit: 'm/s', low: 0, high: 60 },
  wind_direction: { name: 'wind_direction_10m', unit: '°', low: 0, high: 360 },
};
const text = (e) => String((e && e.message) || e);
const noPlace = (why) => Object.assign(new Error(why), { noPlace: true }); // also a value of the place before does not count any more

const number = (v) => (v === undefined || v === null || String(v).trim() === '' ? NaN : Number(v));
/** Two decimals are about 1 km: enough for weather, and no address. 0, 0 is what nobody filled in. null: no location. */
function placeOf(row, from) {
  const lat = number(row && row.latitude), lon = number(row && row.longitude);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0) ? { latitude: Math.round(lat * 100) / 100, longitude: Math.round(lon * 100) / 100, from } : null;
}
const addressOf = (p) => 'https://api.open-meteo.com/v1/forecast?latitude=' + p.latitude + '&longitude=' + p.longitude + '&current=' + Object.values(FIELDS).map((f) => f.name).join(',') + '&temperature_unit=celsius&wind_speed_unit=ms&timeformat=unixtime&timezone=UTC';

/** The settings first, then the one site of the platform, then the place of the model. A platform that does not answer changes no known place. */
async function find(http, given, kept) {
  const own = placeOf(given, 'settings');
  if (own) return own;
  if (number(given.latitude) || number(given.longitude)) throw noPlace('the latitude and longitude in the settings are no location');
  let sites = [];
  try {
    const { data } = await http.get('/api/v1/sites', { params: { pageSize: 500 } });
    sites = ((data && data.sites) || []).map((s) => placeOf(s, 'site')).filter(Boolean);
  } catch (e) {
    if (kept) return kept;
    if (![401, 403, 404, 501].includes(e && (e.status || (e.response && e.response.status)))) throw new Error('the sites of the platform could not be read');
  }
  if (sites.length > 1) throw noPlace('several sites have a location: set one in the settings');
  const place = sites[0] || placeOf(given.model, 'model');
  if (!place) throw noPlace('no location is known: set one in the settings, or on the site in Normal Framework');
  return place;
}

async function ask(fetcher, place, now) {
  const r = await fetcher(addressOf(place), { redirect: 'error', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(WAIT_MS) });
  if (!r.ok) throw new Error('the weather service answers HTTP ' + r.status);
  const doc = await r.json();
  const current = (doc && doc.current) || {};
  const units = (doc && doc.current_units) || {};
  if (Units.unitOf(units.temperature_2m) !== 'C') throw new Error('the weather service names no °C');
  const no = Units.valueProblem('outdoor_temp', current.temperature_2m);
  if (no) throw new Error(no);
  const at = current.time * 1000;
  if (!Number.isFinite(at) || at > now) throw new Error('its time is not known or in the future. Check the clock of this device');
  const values = { outdoor_temp: current.temperature_2m };
  for (const [id, f] of Object.entries(FIELDS)) { // one that is missing or strange is left out, and the twin server says that it is assumed
    const v = current[f.name];
    if (f.unit && units[f.name] === f.unit && typeof v === 'number' && v >= f.low && v <= f.high) values[id] = v;
  }
  return { values, at };
}

/** `memory` is an object that lives as long as the process: what was learned last, and the call that may still hang. */
function createWebWeather({ http, store, clock, fetcher, memory = {}, allMs = ALL_MS }) {
  /** Looks at what is stored and asks when it is time. `op.over` is set when its time is up: then it changes nothing any more. */
  async function renew(op, given, key, now) {
    let kept = (await store.get(KEY)) || {};
    if (op.over) return;
    if (memory.kept && !(kept.tried_at > memory.kept.tried_at)) kept = memory.kept; // the store may be behind
    if (kept.key !== key) kept = { key }; // other settings or another model: nothing of the place before
    if (now - kept.tried_at < (kept.why ? AGAIN_MS : EVERY_MS) && now >= kept.tried_at) { memory.kept = kept; return; }
    try {
      const place = await find(http, given, kept.place);
      const same = kept.place && kept.place.latitude === place.latitude && kept.place.longitude === place.longitude;
      kept = { ...(same ? kept : { key }), place };
      kept = { ...kept, ...(await ask(fetcher, place, now)), why: '' };
    } catch (e) { kept = { ...(e && e.noPlace ? { key } : kept), why: text(e) }; }
    if (op.over) return;
    memory.kept = { ...kept, tried_at: now };
    await store.set(KEY, memory.kept);
  }
  return {
    /** { values, at, place } with the newest weather, or { why }. `given` is true, or { latitude, longitude, model }. It never throws and never hangs. */
    async read(given) {
      const now = clock.now();
      const where = given === true ? {} : given;
      const key = JSON.stringify(where);
      let problem = '';
      if (memory.op && now - memory.op.since < STUCK_MS && now >= memory.op.since) problem = 'an earlier request still hangs';
      else {
        const op = memory.op = { since: now, over: false };
        const work = renew(op, where, key, now).catch((e) => { if (!op.over) problem = 'the stored weather could not be used: ' + text(e); }).finally(() => { if (memory.op === op) memory.op = null; });
        let timer;
        await Promise.race([work, new Promise((done) => { timer = setTimeout(() => { op.over = true; done(); }, allMs); })]);
        clearTimeout(timer);
        if (op.over) problem = 'it took longer than ' + allMs / 1000 + ' s';
      }
      const kept = memory.kept && memory.kept.key === key ? memory.kept : {};
      const why = problem || kept.why;
      if (kept.values && now >= kept.at && now - kept.at <= OLD_MS) return { values: kept.values, at: kept.at, place: FROM[kept.place.from], ...(why ? { problem: why } : {}) };
      return { why: 'web weather: ' + (why || 'the newest value is older than an hour') };
    },
  };
}

module.exports = { createWebWeather, FIELDS, placeOf, KEY, EVERY_MS, OLD_MS, STUCK_MS };
