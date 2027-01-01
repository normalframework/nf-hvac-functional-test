// A package that only watches: it reads everything, writes nothing but its own records, and says so.
'use strict';

const { fault } = require('./nf_points.js');
const { createOutputReads } = require('./nf_relays.js');

/** The outputs of a package that only watches. What another version left behind is looked at. Nothing is ended here either: its lease ends it. */
function createNoOutputs(http, points, config, options) {
  const never = async () => { throw fault('watch_only', 'this package only watches and sends no command, also none that gives back'); };
  return { ...createOutputReads(http, points, config, options), allowed: false, start: never, extend: never, cancel: never, write: never, clear: never };
}

/** For simulated relays that another version had in its own memory: they ended with it. */
const NO_RELAYS = { kind: 'none', slot: 12, allowed: false, cancel: async () => {}, holders: async () => [], settle: async () => ({ present: 0, slot: null, array: Array(16).fill(null) }) };

/** The platform for a hook that only watches: everything can be read, and only the records of this service can be written. `refused` counts the rest. */
function watchOnly(http, may = (path, body) => path === '/api/v1/point/configkeys' && String(body && body.key).startsWith('energyplus-twin/edge/')) {
  const gate = {
    refused: 0,
    get: (path, options) => http.get(path, options),
    async post(path, body) {
      if (!may(path, body)) { gate.refused++; throw fault('watch_only', 'this package only watches: POST ' + path + ' was not sent'); }
      return http.post(path, body);
    },
  };
  return gate;
}

const POINTS = ['zone', 'heat', 'cool', 'fan', 'pretend_cooling', 'weather', 'web_weather', 'sensors', 'approval', 'twin_url', 'bench_start', 'link'];
/** A stored configuration as a package that only watches uses it: times and setpoints count, the points and the mode are those of the package. */
function watchConfig(stored, own) {
  const kept = Object.fromEntries(Object.entries(stored || {}).filter(([k]) => !POINTS.includes(k)));
  const { heat, cool, fan, approval, ...points } = own; // a package that names an output is refused where it is built, and once more here
  return { ...kept, ...points, mode: 'shadow' };
}
/** Why a package that only watches does not take this configuration; empty when it does. */
function watchRefuses(given) {
  const named = POINTS.filter((k) => given && given[k] !== undefined);
  if (given && given.mode !== undefined && given.mode !== 'shadow') return 'this package only watches: the mode ' + given.mode + ' is not in it';
  return named.length ? 'this package only watches: ' + named.join(', ') + ' come with the package and are not set here' : '';
}

/** Whether what was measured is enough to compare the simulation with the building. What is missing is named and never made up. */
function comparison(rows, twin, rooms = []) {
  const missing = [];
  if (!twin) missing.push('the twin server');
  if (!rows.some((r) => r.point === 'zone_temp' || rooms.includes(r.point))) missing.push('the zone temperature');
  if (!rows.some((r) => r.point === 'outdoor_temp')) missing.push('the outdoor temperature');
  if (!rows.some((r) => r.point === 'heating_setpoint_c')) missing.push('what the equipment does');
  const asked = rows.asked === true;
  return missing.length ? { state: 'blocked', missing, text: 'Not possible, not known: ' + missing.join(', ') + '. The calls say what the thermostat would ask for, not what the equipment did' }
    : { state: 'ready', missing, text: asked ? 'Possible: weather and zone are measured. No relay is linked, so EnergyPlus does what the thermostat asks for' : 'Possible: weather, zone and equipment are measured' };
}

module.exports = { createNoOutputs, NO_RELAYS, watchOnly, watchConfig, watchRefuses, comparison };
