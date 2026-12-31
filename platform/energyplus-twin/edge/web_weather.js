// The outdoor temperature from the web, for a building without an outdoor sensor. EnergyPlus follows a building only with the weather of now.
//
// Taken over from the weather hook of the Open-FDD app (hooks/weather.js, MIT License, Copyright (c) 2026 Ben Bartling): Open-Meteo without a
// key, the order in which a location is looked for, and the off switch. Here it has no process of its own, writes no BACnet value and no point,
// and a value keeps the time for which the service gives it: an old value never looks new.
//
// It only runs after the thermostat has decided, so an internet that is slow or gone delays nothing.
'use strict';

const Units = require('./units.js');

const KEY = 'energyplus-twin/edge/web-weather';
const EVERY_MS = 600000; // the service has a new value every 15 minutes
const AGAIN_MS = 120000; // after a failure
const OLD_MS = 3600000; // older than this it is not the weather of now
const WAIT_MS = 5000;
const FROM = { settings: 'the settings', site: 'the site in Normal Framework', model: 'the building model' };

const number = (v) => (v === undefined || v === null || String(v).trim() === '' ? NaN : Number(v));
/** Two decimals are about 1 km: enough for weather, and no address. 0, 0 is what nobody filled in. null: no location. */
function placeOf(row, from) {
  const lat = number(row && row.latitude), lon = number(row && row.longitude);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0) ? { latitude: Math.round(lat * 100) / 100, longitude: Math.round(lon * 100) / 100, from } : null;
}
const addressOf = (p) => 'https://api.open-meteo.com/v1/forecast?latitude=' + p.latitude + '&longitude=' + p.longitude + '&current=temperature_2m&temperature_unit=celsius&timeformat=unixtime&timezone=UTC';

/** The settings first, then the one site of the platform, then the place of the model. A platform that does not answer changes no known place. */
async function find(http, given, kept) {
  const own = placeOf(given, 'settings');
  if (own) return own;
  if (number(given.latitude) || number(given.longitude)) throw new Error('the latitude and longitude in the settings are no location');
  let sites = [];
  try {
    const { data } = await http.get('/api/v1/sites', { params: { pageSize: 500 } });
    sites = ((data && data.sites) || []).map((s) => placeOf(s, 'site')).filter(Boolean);
  } catch (e) {
    if (kept) return kept;
    if (![401, 403, 404, 501].includes(e && (e.status || (e.response && e.response.status)))) throw new Error('the sites of the platform could not be read');
  }
  if (sites.length > 1) throw new Error('several sites have a location: set one in the settings');
  const place = sites[0] || placeOf(given.model, 'model');
  if (!place) throw new Error('no location is known: set one in the settings, or on the site in Normal Framework');
  return place;
}

async function ask(fetcher, place, now) {
  const r = await fetcher(addressOf(place), { redirect: 'error', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(WAIT_MS) });
  if (!r.ok) throw new Error('the weather service answers HTTP ' + r.status);
  const doc = await r.json();
  const current = (doc && doc.current) || {};
  if (Units.unitOf(doc && doc.current_units && doc.current_units.temperature_2m) !== 'C') throw new Error('the weather service names no °C');
  const no = Units.valueProblem('outdoor_temp', current.temperature_2m);
  if (no) throw new Error(no);
  const at = current.time * 1000;
  if (!Number.isFinite(at) || at > now) throw new Error('its time is not known or in the future. Check the clock of this device');
  return { value_c: current.temperature_2m, at };
}

function createWebWeather({ http, store, clock, fetcher }) {
  return {
    /** { value_c, at, place } with the newest value, or { why }. `given` is true, or { latitude, longitude, model }. It never throws. */
    async read(given) {
      const now = clock.now();
      let kept = null;
      let why = '';
      try {
        kept = (await store.get(KEY)) || {};
        if (!(now - kept.tried_at < (kept.why ? AGAIN_MS : EVERY_MS) && now >= kept.tried_at)) {
          try {
            const place = await find(http, given === true ? {} : given, kept.place);
            const same = kept.place && kept.place.latitude === place.latitude && kept.place.longitude === place.longitude;
            kept = { ...(same ? kept : {}), place };
            kept = { ...kept, ...(await ask(fetcher, place, now)), why: '' };
          } catch (e) { kept = { ...kept, why: String((e && e.message) || e) }; }
          kept.tried_at = now;
          await store.set(KEY, kept);
        }
        why = kept.why;
      } catch (e) { why = 'the stored weather could not be used: ' + String((e && e.message) || e); }
      const has = kept && Number.isFinite(kept.value_c) && now >= kept.at && now - kept.at <= OLD_MS;
      if (has) return { value_c: kept.value_c, at: kept.at, place: FROM[kept.place.from], ...(why ? { problem: why } : {}) };
      return { why: 'web weather: ' + (why || 'the newest value is older than an hour') };
    },
  };
}

module.exports = { createWebWeather, placeOf, KEY, EVERY_MS, OLD_MS };
