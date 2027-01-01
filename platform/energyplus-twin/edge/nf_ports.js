// Normal Framework behind the ports of service.js. Only this file knows its paths. `http` is sdk.http, an axios client.
//
// Used from the API definitions of Normal Framework 3.10: config keys (kept in its Redis, no expiry), commands (the name of an active
// command is unique, writes go back when it ends or expires, one point can be cleared), point lists by page, and BACnet property reads.
'use strict';

const cdl = require('../controller/thermostat_core.js');
const Units = require('./units.js');

const COMMAND_NAME = 'eplus-twin-output'; // the same name as in the page, so that only one of them can hold the outputs
const LAYER = 'default';
const PAGE = 200;
const PERCENT = /^(%|percent|pct)$/i;
const AT_ONCE = 50; // points in one address of a request
const MOST_IN_ONE = 1000; // readings that the twin server takes in one request, MAX_POLL_ROWS in twin_server/inbox.py; a test compares them
const PUSH_MS = 20000; // of a minute, for sending what waits
const LIST_MS = 3600000;
const SETTLE_READS = 8;
const SETTLE_MS = 700;
const FRESH_MS = 45000; // what the platform says of a point in use is asked again each minute: its device, its unit and its marks can change at any time
/** Marks of the platform that make a temperature useless. Others, such as noisy, are for people. */
const BAD = { NEVER_REPORTED: 'never had a value', STALE: 'does not report any more', DEAD: 'does not report any more', SENTINEL_VALUE: 'shows the value of a broken sensor', OUT_OF_RANGE_HARD: 'is outside every possible range', RAILED_HIGH: 'stands at the end of its range', RAILED_LOW: 'stands at the end of its range' };
const qualityProblem = (p) => { const bad = (p.quality_flags || p.qualityFlags || []).map((f) => String(f).replace('QUALITY_FLAG_', '')).find((f) => BAD[f]); return bad ? 'the platform marks it ' + bad + ': it ' + BAD[bad] : ''; };
/** Other weather is not converted: it is sent in the unit that the twin server counts with, or not at all. */
const WEATHER = {
  outdoor_humidity: { unit: /^(%|%_?rh|percent(_?relative_?humidity)?)$/i, low: 0, high: 100 },
  sun_direct: { unit: /^(w\/m2|w\/m²|watts?_?per_?square_?met(er|re))$/i, low: 0, high: 1500 }, // at a right angle to its rays
  sun_diffuse: { unit: /^(w\/m2|w\/m²|watts?_?per_?square_?met(er|re))$/i, low: 0, high: 1500 }, // on the ground
  wind_speed: { unit: /^(m\/s|meters?_?per_?second)$/i, low: 0, high: 75 },
  wind_direction: { unit: /^(°|deg|degrees?|degrees?_?angular)$/i, low: 0, high: 360 }, // from where it blows, north is 0
};

const fault = (code, text) => Object.assign(new Error(text), { code });
const encode = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
const decode = (raw) => JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));

function createStore(http) {
  return {
    async get(key) {
      const { data } = await http.get('/api/v1/point/configkeys', { params: { keys: key } });
      const raw = data && data.values && data.values[key];
      return raw ? decode(raw) : null;
    },
    async set(key, value) { await http.post('/api/v1/point/configkeys', { key, value: encode(value) }); },
  };
}

/** Which device a point is on, as far as the platform says. `id` is the BACnet device instance. */
function deviceOf(p) {
  const a = (p.hpldata && p.hpldata.deviceAddress) || {};
  const id = a.deviceId || (p.attrs && p.attrs.device_id) || '';
  return { id: String(id), net: Number(a.net || 0), mac: a.mac || '', adr: a.adr || '' };
}
const deviceText = (d) => (d.id ? 'device ' + d.id : d.mac ? 'address ' + d.mac + (d.net ? ' on network ' + d.net : '') : 'unknown device');

/** '' when the point is the approved one, else what differs. What nobody recorded can not be compared, and is said so. */
function pinProblem(p, pin) {
  if (!pin || !pin.uuid || !pin.object || !pin.device) return 'the review did not record which point and device this is';
  if (p.uuid !== pin.uuid) return 'it is another point';
  if (p.protocolId !== pin.object) return 'it is ' + (p.protocolId || 'no BACnet object') + ', reviewed was ' + pin.object;
  const is = deviceOf(p);
  let compared = 0;
  for (const key of ['id', 'net', 'mac', 'adr']) {
    if (pin.device[key] === undefined || pin.device[key] === '') continue;
    if (String(is[key]) !== String(pin.device[key])) return 'it is on ' + deviceText(is) + ', reviewed was ' + deviceText({ id: '', net: 0, mac: '', adr: '', ...pin.device });
    compared += key === 'net' ? 0 : 1;
  }
  if (compared && pin.unit !== undefined && String(p.units || '') !== String(pin.unit)) return 'its unit is ' + (p.units || 'not set') + ', reviewed was ' + (pin.unit || 'not set');
  return compared ? '' : 'the review did not record the device';
}

function createPoints(http, clock) {
  let list = null;
  let readAt = 0;
  const known = new Map();
  async function all(maxAge = LIST_MS) {
    if (list && clock.now() - readAt < maxAge && clock.now() >= readAt) return list;
    const found = new Map();
    for (let page = 0; page < 200; page++) {
      const { data } = await http.get('/api/v1/point/points', { params: { layer: LAYER, page_size: PAGE, page_offset: page * PAGE } });
      const rows = (data && data.points) || [];
      const before = found.size;
      rows.forEach((p) => found.set(p.uuid, p));
      const total = Number((data && data.totalCount) || 0);
      if (!rows.length || found.size === before || (total ? found.size >= total : rows.length < PAGE)) break;
    }
    list = [...found.values()];
    readAt = clock.now();
    return list;
  }
  /** One point as the platform describes it now, or undefined. A platform that can not give single points is asked for its whole list. */
  async function current(uuid) {
    const had = known.get(uuid);
    if (had && clock.now() - had.at < FRESH_MS && clock.now() >= had.at) return had.p;
    let data = null;
    try { ({ data } = await http.get('/api/v1/point/points-id', { params: { layer: LAYER, uuids: uuid } })); } catch (e) {
      if (![400, 404, 405, 501].includes(e && e.response && e.response.status)) throw e;
    }
    const rows = data && typeof data === 'object' ? data.points || [] : await all(FRESH_MS);
    const p = rows.find((x) => x.uuid === uuid);
    known.set(uuid, { p, at: clock.now() });
    return p;
  }
  /** Reviewed points of a big building in few requests, so that find() has them at hand. What does not come is asked for one by one. */
  async function ahead(bindings) {
    const wanted = [...new Set(bindings.filter((b) => b && b.pin && b.pin.uuid).map((b) => b.pin.uuid))].filter((uuid) => { const had = known.get(uuid); return !(had && clock.now() - had.at < FRESH_MS && clock.now() >= had.at); });
    for (let i = 0; wanted.length > 1 && i < wanted.length; i += AT_ONCE) {
      const q = new URLSearchParams({ layer: LAYER });
      wanted.slice(i, i + AT_ONCE).forEach((uuid) => q.append('uuids', uuid));
      let data;
      try { ({ data } = await http.get('/api/v1/point/points-id?' + q)); } catch (e) {
        if ([400, 404, 405, 501].includes(e && e.response && e.response.status)) return;
        throw e;
      }
      if (!data || typeof data !== 'object') return;
      for (const p of data.points || []) known.set(p.uuid, { p, at: clock.now() });
    }
  }
  /** One point. A reviewed one is found by its UUID and has to be the same as then. A name or object that fits several is refused. */
  async function find(binding, what) {
    if (!binding) throw fault('point_missing', 'no ' + what + ' is set');
    if (binding.pin) {
      const p = await current(binding.pin.uuid);
      if (!p) throw fault('point_missing', 'the reviewed point is not on this platform any more');
      const why = pinProblem(p, binding.pin);
      if (why) throw fault('wrong_device', why);
      return p;
    }
    const hits = (await all()).filter((p) => p.uuid === binding.name || p.name === binding.name || p.protocolId === binding.name);
    if (hits.length > 1) throw fault('point_ambiguous', hits.length + ' points match "' + binding.name + '" (' + [...new Set(hits.map((p) => deviceText(deviceOf(p))))].slice(0, 4).join(', ') + ')');
    if (!hits.length) throw fault('point_missing', 'no point matches "' + binding.name + '"');
    const p = await current(hits[0].uuid);
    if (!p) throw fault('point_missing', 'no point matches "' + binding.name + '" any more');
    return p;
  }
  /** The newest value of each point, in one request. */
  async function newest(points) {
    const now = clock.now();
    const q = new URLSearchParams({ from: new Date(now - 900000).toISOString(), to: new Date(now + 120000).toISOString(), count: '1', reverse: 'true' });
    points.forEach((p) => q.append('uuids', p.uuid));
    const { data } = await http.get('/api/v1/point/data?' + q);
    const out = new Map();
    for (const row of (data && data.data) || []) {
      for (const v of row.values || []) {
        const at = Date.parse(v.ts);
        const raw = [v.real, v.double, v.unsigned, v.signed, v.enumerated, v.int, v.boolean].find((x) => x !== undefined && x !== null);
        const old = out.get(row.uuid);
        if (Number.isFinite(at) && raw !== undefined && (!old || at > old.at)) out.set(row.uuid, { value: Number(raw), at });
      }
    }
    return out;
  }
  return { all, ahead, find, newest };
}

/** A temperature in °C, for the decision and for what is sent on: there is no other conversion. Throws when it is not sure what the number means. */
function temperature(id, value, binding, p) {
  const { unit, problem } = Units.temperatureUnit({ device: p.units, reviewed: binding.pin && binding.pin.unit, binding: binding.real_unit });
  if (problem) throw fault('unit_unknown', problem);
  const value_c = Units.toC(value, unit);
  const no = Units.valueProblem(id, value_c);
  if (no) throw fault('sensor_range', no);
  return value_c;
}

/** A review names the device by its number and its address. One of them alone can be on another device after a change. */
function wholeReview(binding) {
  const d = binding && binding.pin && binding.pin.device;
  if (binding && binding.pin && !(d && typeof d === 'object' && d.id && (d.mac || d.adr))) throw fault('wrong_device', 'the review did not record the whole device: its number and its address');
}

function createInputs(http, points, web = null) {
  const relayOf = async (binding, what) => {
    const p = await points.find(binding, what);
    return { p, state: await readRelay(http, p) };
  };
  return {
    async zone(config) {
      wholeReview(config.zone);
      const p = await points.find(config.zone, 'zone temperature sensor');
      const seen = (await points.newest([p])).get(p.uuid);
      const out = { source: 'measured', name: p.name, object: p.protocolId, device: deviceText(deviceOf(p)) };
      const bad = qualityProblem(p);
      if (bad) return { ...out, error: bad, code: 'sensor_quality' };
      if (!seen) return { ...out, error: 'no value in the last 15 minutes', code: 'sensor_missing' };
      try {
        return { ...out, value_c: temperature('zone_temp', seen.value, config.zone, p), at: seen.at };
      } catch (e) { return { ...out, error: e.message, code: e.code }; }
    },
    async relays(config) {
      const out = {};
      for (const role of ['heat', 'cool', 'fan']) {
        if (config[role]) out[role] = await relayOf(config[role], role + ' output').then((r) => r.state).catch((e) => ({ name: config[role].name, problem: String(e.message || e), code: e.code || 'communication' }));
      }
      return Object.keys(out).length ? out : null;
    },
    /** What the twin gets: measured weather and sensors, and what the equipment was seen to do. A value that is not there or not sure is left
     *  out, and `left_out` says which and why. */
    async telemetry(config, seen) {
      const rows = [];
      const add = (point, value, at, more) => { if (Number.isFinite(value) && Number.isFinite(at)) rows.push({ point, value, event: new Date(at).toISOString(), ...more }); };
      if (seen.mode === 'bench') return rows; // a simulated house is no measurement
      rows.left_out = [];
      rows.rooms = ['zone_temp', ...(config.sensors || []).filter((s) => s.room).map((s) => s.id)];
      const leave = (point, why) => rows.left_out.push({ point, why: String(why) });
      if (!seen.zone.error) add('zone_temp', seen.zone.value_c, seen.zone.at);
      else leave('zone_temp', seen.zone.error);
      const wanted = [];
      const more = new Set(config.sensors || []); // rooms, coils, valves and running states
      const listed = [...(config.weather || []), ...more];
      let gone = null;
      try { await points.ahead(listed); } catch (e) { gone = e; } // no answer: not asked again five hundred times
      for (const b of listed) {
        try {
          if (gone) throw gone;
          wholeReview(b);
          wanted.push({ b, p: await points.find(b, b.id) });
        } catch (e) { leave(b.id, e.message || e); }
      }
      const values = new Map();
      for (let i = 0; i < wanted.length; i += AT_ONCE) for (const [k, v] of await points.newest(wanted.slice(i, i + AT_ONCE).map((w) => w.p))) values.set(k, v);
      for (const { b, p } of wanted) {
        const v = values.get(p.uuid);
        const bad = v ? qualityProblem(p) : 'no value in the last 15 minutes';
        const rule = WEATHER[b.id];
        if (bad) leave(b.id, bad);
        else if (more.has(b) && /^(valve|status):|[.]damper_fraction$/.test(b.id)) {
          const damper = b.id.endsWith('.damper_fraction');
          const valve = damper || b.id.startsWith('valve:'); // both are percent on the device; the model has a damper from 0 to 1
          if (valve && !PERCENT.test(String(b.real_unit || p.units || ''))) leave(b.id, 'its unit is ' + (b.real_unit || p.units || 'not set') + ' and not percent');
          else if (!(valve ? v.value >= 0 && v.value <= 100 : v.value === 0 || v.value === 1)) leave(b.id, v.value + ' is no reading');
          else add(b.id, damper ? v.value / 100 : v.value, v.at);
        } else if (more.has(b) || b.id === 'outdoor_temp') {
          try { add(b.id, temperature(b.id === 'outdoor_temp' ? b.id : b.room ? 'zone_temp' : 'equipment_temp', v.value, b, p), v.at); } catch (e) { leave(b.id, e.message); }
        } else if (!rule) leave(b.id, 'the twin server knows no such weather');
        else if (![p.units, b.real_unit].filter(Boolean).length || ![p.units, b.real_unit].filter(Boolean).every((u) => rule.unit.test(u))) leave(b.id, 'its unit is ' + (b.real_unit || p.units || 'not set'));
        else if (!(v.value >= rule.low && v.value <= rule.high)) leave(b.id, v.value + ' is no reading');
        else add(b.id, v.value, v.at);
      }
      if (web && config.web_weather) {
        const linked = new Set((config.weather || []).map((b) => b.id)); // one source for each: a linked sensor that fails is not replaced
        const w = rows.web_weather = await web.read(config.web_weather);
        if (w.why && !linked.has('outdoor_temp')) leave('outdoor_temp', w.why);
        for (const [id, value] of Object.entries(w.values || {})) if (!linked.has(id)) add(id, value, w.at, { source: 'web' }); // the twin server and its pages say so too
      }
      const on = (role) => { const r = seen.relays && seen.relays[role]; return r && !r.problem && Array.isArray(r.array) && r.array.length === 16 && (r.present === 0 || r.present === 1) ? r.present === 1 : null; };
      const heating = on('heat');
      const cooling = on('cool');
      const order = (call) => { // what EnergyPlus is told to do
        // In one step of ten minutes a relay goes on and off. So EnergyPlus gets the setpoints then and works out the mean by itself. It stays off when a call is not followed.
        const wanted = seen.call || {}, ignored = (wanted.heat && !call.heating) || (wanted.cool && !call.cooling);
        const c = config.link && config.link.step_minutes > 1 ? { heating_setpoint_c: seen.setpoints.heat_c, cooling_setpoint_c: seen.setpoints.cool_c, unit_enable: ignored ? 0 : 1 }
          : cdl.commands(call, seen.setpoints.heat_c, seen.setpoints.cool_c, 'auto');
        const takes = config.link && new Set(config.link.points.map((p) => p.point));
        for (const [name, value] of Object.entries(c)) if (value !== null && !(takes && !takes.has(name))) add(name, value, seen.now);
      };
      if (heating !== null) add('heat_relay', heating ? 1 : 0, seen.now); // read back from the device, not what was asked for
      if (on('fan') !== null) add('fan_relay', on('fan') ? 1 : 0, seen.now, { local: true }); // for the page: EnergyPlus runs its own fan
      if (cooling !== null && !seen.relays.cool.pretend) add('cool_relay', cooling ? 1 : 0, seen.now);
      if (heating !== null && cooling !== null && !(heating && cooling)) order({ heating, cooling });
      else if (!config.heat && !config.cool && seen.call) { // no relay is linked: EnergyPlus follows the thermostat itself
        order({ heating: seen.call.heat, cooling: seen.call.cool });
        rows.asked = true;
      }
      return rows;
    },
  };
}

const scalar = (v) => { const x = [v.enumerated, v.unsigned, v.real, v.boolean].find((y) => y !== undefined && y !== null); return x === undefined || !Number.isFinite(Number(x)) ? null : Number(x); };
/** One slot of a priority array: null only when the device says that it is empty. What can not be read is not empty. */
const UNREADABLE = 'unreadable';
const slotValue = (v) => (v && v.null === true ? null : v && typeof v === 'object' && scalar(v) !== null ? scalar(v) : UNREADABLE);

async function readRelay(http, p) {
  const object = /^bo\.(\d+)$/.exec(p.protocolId || '');
  if (!object) throw fault('point_type', p.name + ' is no BACnet binary output');
  const a = (p.hpldata && p.hpldata.deviceAddress) || {};
  if (!a.mac) throw fault('point_address', p.name + ' has no BACnet address, so it can not be read back');
  const params = { 'object_id.object_type': 'OBJECT_BINARY_OUTPUT', 'object_id.instance': object[1], array_index: '4294967295', 'device_address.mac': a.mac, 'device_address.port_id': String(a.portId || 1), ...(a.net ? { 'device_address.net': String(a.net) } : {}), ...(a.adr ? { 'device_address.adr': a.adr } : {}) };
  const property = async (id) => {
    let why = '';
    for (let i = 0; i < 2; i++) { // a busy trunk loses a read now and then
      try {
        const { data } = await http.get('/api/v1/bacnet/readproperty', { params: { ...params, property_id: id } });
        if (data && data.value) return data.value;
        why = 'no value';
      } catch (e) { why = String(e.message || e); }
    }
    throw fault('communication', p.name + ' could not be read: ' + why);
  };
  const array = ((await property('PROP_PRIORITY_ARRAY')).array || []).map(slotValue);
  const present = scalar(await property('PROP_PRESENT_VALUE'));
  const at = array.findIndex((v) => v !== null);
  return { name: p.name, object: p.protocolId, device: deviceText(deviceOf(p)), array, slot: at < 0 ? null : at + 1, present, at: Date.now() };
}

/** What can be seen of the outputs. It reads, and it has nothing to write with: that is in nf_outputs.js, which a package that only watches leaves out. */
function createOutputReads(http, points, config, { slot = 12, pause = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const point = async (role) => {
    if (!config[role] || !config[role].pin) throw fault('not_approved', 'the ' + role + ' output is not reviewed');
    return points.find(config[role], role + ' output');
  };
  const read = async (role) => readRelay(http, await point(role));
  return {
    kind: 'BACnet output', slot, point, read,
    /** The active commands with our name, whoever started them: at most one, because the platform gives the name once. */
    async holders() {
      const found = [];
      for (let page = 0; page < 50; page++) {
        const { data } = await http.get('/api/v2/command', { params: { page_size: PAGE, page_offset: page * PAGE } });
        if (!data || !Array.isArray(data.commands)) { if (data && Number(data.total_count || data.totalCount || 0) === 0) break; throw fault('communication', 'the list of commands could not be read'); }
        found.push(...data.commands.filter((c) => c.name === COMMAND_NAME).map((c) => String(c.id)));
        if (data.commands.length < PAGE) break;
      }
      return found;
    },
    async settle(role, on) {
      let seen = null;
      for (let i = 0; i < SETTLE_READS; i++) {
        if (i) await pause(SETTLE_MS);
        seen = await read(role);
        if (on ? seen.present === 1 && seen.slot === slot : seen.array[slot - 1] === null) break;
      }
      return seen;
    },
  };
}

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
    /** What EnergyPlus says to the newest minute, by point, or null while it says nothing. */
    answers: async () => {
      const got = await call('GET', '/api/live/latest');
      const values = Object.fromEntries((got.points || []).filter((p) => typeof p.simulated === 'number' && Number.isFinite(p.simulated)).map((p) => [p.point, p.simulated]));
      return got.session && Object.keys(values).length ? { at: now(), values } : null;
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
          const got = await call('POST', '/api/live/readings', { readings: sending, sent_at: new Date().toISOString(), ...(sender ? { sender } : {}) });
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

module.exports = { COMMAND_NAME, LAYER, MOST_IN_ONE, UNREADABLE, fault, createStore, createPoints, createInputs, createOutputReads, createNoOutputs, NO_RELAYS, watchOnly, watchConfig, watchRefuses, comparison, createTwin, senderOf, WEATHER, createBench, deviceOf, deviceText, pinProblem };
