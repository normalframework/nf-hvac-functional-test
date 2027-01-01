// What is measured: the zone sensor for the thermostat, and everything that EnergyPlus and the page get. Reads only.
'use strict';

const cdl = require('../controller/thermostat_core.js');
const Units = require('./units.js');
const { AT_ONCE, fault, qualityProblem, deviceOf, deviceText } = require('./nf_points.js');
const { readRelay } = require('./nf_relays.js');

const PERCENT = /^(%|percent|pct)$/i;
/** Other weather is not converted: it is sent in the unit that the twin server counts with, or not at all. */
const WEATHER = {
  outdoor_humidity: { unit: /^(%|%_?rh|percent(_?relative_?humidity)?)$/i, low: 0, high: 100 },
  sun_direct: { unit: /^(w\/m2|w\/m²|watts?_?per_?square_?met(er|re))$/i, low: 0, high: 1500 }, // at a right angle to its rays
  sun_diffuse: { unit: /^(w\/m2|w\/m²|watts?_?per_?square_?met(er|re))$/i, low: 0, high: 1500 }, // on the ground
  wind_speed: { unit: /^(m\/s|meters?_?per_?second)$/i, low: 0, high: 75 },
  wind_direction: { unit: /^(°|deg|degrees?|degrees?_?angular)$/i, low: 0, high: 360 }, // from where it blows, north is 0
};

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
      const cooling = config.mode === 'field' && !config.cool && !config.pretend_cooling ? false : on('cool'); // equipment that only heats never cools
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
      if (cooling !== null && seen.relays && seen.relays.cool && !seen.relays.cool.pretend) add('cool_relay', cooling ? 1 : 0, seen.now);
      if (heating !== null && cooling !== null && !(heating && cooling)) order({ heating, cooling });
      else if (!config.heat && !config.cool && seen.call) { // no relay is linked: EnergyPlus follows the thermostat itself
        order({ heating: seen.call.heat, cooling: seen.call.cool });
        rows.asked = true;
      }
      return rows;
    },
  };
}

module.exports = { WEATHER, createInputs };
