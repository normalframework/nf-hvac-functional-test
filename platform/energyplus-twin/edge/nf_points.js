// BACnet points of Normal Framework: find the reviewed one, make sure that it is still the same, and read its newest value.
'use strict';

/** An error with a code that the service and the page understand. */
const fault = (code, text) => Object.assign(new Error(text), { code });

const LAYER = 'default';
const PAGE = 200;
const AT_ONCE = 50; // points in one address of a request
const LIST_MS = 3600000;
const FRESH_MS = 45000; // what the platform says of a point in use is asked again each minute: its device, its unit and its marks can change at any time

/** Marks of the platform that make a temperature useless. Others, such as noisy, are for people. */
const BAD = { NEVER_REPORTED: 'never had a value', STALE: 'does not report any more', DEAD: 'does not report any more', SENTINEL_VALUE: 'shows the value of a broken sensor', OUT_OF_RANGE_HARD: 'is outside every possible range', RAILED_HIGH: 'stands at the end of its range', RAILED_LOW: 'stands at the end of its range' };
const qualityProblem = (p) => { const bad = (p.quality_flags || p.qualityFlags || []).map((f) => String(f).replace('QUALITY_FLAG_', '')).find((f) => BAD[f]); return bad ? 'the platform marks it ' + bad + ': it ' + BAD[bad] : ''; };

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

module.exports = { LAYER, PAGE, AT_ONCE, fault, qualityProblem, deviceOf, deviceText, pinProblem, createPoints };
