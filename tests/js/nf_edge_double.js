// A test double of the parts of Normal Framework that the edge service uses: config keys, points by page, values, BACnet reads and commands
// with leases. In memory, no equipment. `http` looks like sdk.http; serve() gives the same over loopback HTTP.
'use strict';
const http = require('node:http');

const point = (uuid, name, protocolId, deviceId, units = '') => ({ uuid, name, protocolId, units, layer: 'default', attrs: { device_id: String(deviceId) }, hpldata: { deviceAddress: { mac: '0b0b0' + deviceId, net: 0, adr: '', deviceId, portId: 1 } } });

function createDouble({ clock = { now: () => Date.now() }, points, slot = 12 } = {}) {
  const nf = {
    keys: new Map(), commands: new Map(), log: [], faults: {}, stuck: new Set(), values: new Map(), arrays: new Map(), ids: 0,
    points: points || [
      point('u-zone', 'MADE ZONE TEMP', 'ai.301', 11, 'DEG_F'), point('u-oat', 'MADE OUTDOOR', 'ai.1', 11, 'DEG_F'), point('u-heat', 'MADE HEAT', 'bo.401', 11), point('u-cool', 'MADE COOL', 'bo.402', 11),
      ...Array.from({ length: 260 }, (_, i) => point('f' + i, 'OTHER ' + i, 'av.' + i, 50 + (i % 5))), // the wanted ones are not all on the first page
      point('u-late', 'LATE POINT', 'ai.7', 12, 'DEG_C'), point('u-twice-1', 'TWICE', 'ai.9', 12, 'DEG_C'), point('u-twice-2', 'TWICE', 'ai.9', 13, 'DEG_C'),
    ],
  };
  const array = (p) => { if (!nf.arrays.has(p.uuid)) nf.arrays.set(p.uuid, Array(16).fill(null)); return nf.arrays.get(p.uuid); };
  const end = (id) => { const c = nf.commands.get(id); if (!c) return false; nf.commands.delete(id); if (nf.zombie) return true; for (const uuid of c.points) nf.arrays.get(uuid)[slot - 1] = null; return true; };
  nf.lapse = () => { for (const c of [...nf.commands.values()]) if (clock.now() >= c.until) end(c.id); };
  nf.array = (uuid) => array(nf.points.find((p) => p.uuid === uuid));
  nf.writes = () => nf.log.filter((l) => l[0] !== 'GET' && !l[1].includes('/configkeys'));
  const err = (status, message) => Object.assign(new Error(message), { response: { status, data: { message } } });
  nf.handle = async (method, address, body) => {
    const url = new URL(address, 'http://nf');
    const p = url.pathname;
    const q = url.searchParams;
    nf.log.push([method, p, body]);
    if (nf.log.length > 5000) nf.log.splice(0, 1000);
    for (const [part, fault] of Object.entries(nf.faults)) if (fault && (method + ' ' + p).includes(part)) { if (typeof fault === 'function') await fault(body, q); else throw err(fault, 'made fault'); }
    nf.lapse();
    if (p === '/api/v1/point/configkeys') {
      if (method === 'GET') return { values: Object.fromEntries(q.getAll('keys').filter((k) => nf.keys.has(k)).map((k) => [k, nf.keys.get(k)])) };
      nf.keys.set(body.key, body.value);
      return {};
    }
    if (method === 'GET' && p === '/api/v1/point/points') {
      const rows = nf.points.filter((x) => !q.get('layer') || x.layer === q.get('layer'));
      const at = Number(q.get('page_offset') || 0);
      return structuredClone({ points: rows.slice(at, at + Number(q.get('page_size') || 100)), totalCount: String(rows.length) }); // an answer does not change afterwards
    }
    if (method === 'GET' && p === '/api/v1/point/points-id') {
      if (nf.noSingle) return '<!DOCTYPE html><html></html>'; // what the platform says to a path that it does not know
      return structuredClone({ points: nf.points.filter((x) => q.getAll('uuids').includes(x.uuid)) });
    }
    if (method === 'GET' && p === '/api/v1/point/data') return { data: q.getAll('uuids').filter((u) => nf.values.has(u)).map((u) => ({ uuid: u, values: [{ ts: new Date(nf.values.get(u).at).toISOString(), real: nf.values.get(u).value }] })) };
    if (method === 'GET' && p === '/api/v1/bacnet/readproperty') {
      const found = nf.points.find((x) => x.protocolId === 'bo.' + q.get('object_id.instance') && x.hpldata.deviceAddress.mac === q.get('device_address.mac'));
      if (!found) throw err(404, 'unknown object');
      const values = array(found);
      const winner = values.find((v) => v !== null);
      if (q.get('property_id') === 'PROP_PRIORITY_ARRAY') return { value: { array: values.map((v) => (v === null ? { null: true } : { enumerated: v })) } };
      return { value: { enumerated: nf.stuck.has(found.uuid) || winner === undefined ? 0 : winner } };
    }
    if (p === '/api/v2/command' && method === 'POST') {
      if ([...nf.commands.values()].some((c) => c.name === body.name)) throw err(409, 'already exists');
      const c = { id: String(++nf.ids), name: body.name, until: clock.now() + parseInt(body.duration, 10) * 1000, points: new Set() };
      nf.commands.set(c.id, c);
      return { id: c.id, expires_at: new Date(c.until).toISOString() };
    }
    if (p === '/api/v2/command/write' || p === '/api/v2/command/clear') {
      const c = nf.commands.get(String(body.command_id));
      if (!c) throw err(404, 'the command has ended');
      const rows = body.writes || body.clears;
      for (const w of rows) {
        const x = nf.points.find((y) => y.uuid === w.point.uuid);
        if (body.writes) c.points.add(x.uuid); else c.points.delete(x.uuid);
        array(x)[slot - 1] = body.writes ? w.value.real : null;
      }
      return { writes: rows, errors: [] };
    }
    const id = /^\/api\/v2\/command\/(\w+)$/.exec(p);
    if (id && method === 'DELETE') { if (!end(id[1])) throw err(404, 'the command has ended'); return {}; }
    if (id && method === 'POST') { const c = nf.commands.get(id[1]); if (!c) throw err(404, 'the command has ended'); c.until = Date.parse(body.new_expiration); return {}; }
    if (p === '/api/v2/command' && method === 'GET') return { commands: [...nf.commands.values()].map((c) => ({ id: c.id, name: c.name, expires_at: new Date(c.until).toISOString() })) };
    throw err(404, method + ' ' + p + ' is not in the double');
  };
  const query = (path, o) => (o && o.params ? path + '?' + new URLSearchParams(o.params) : path);
  nf.http = { get: async (p, o) => ({ data: await nf.handle('GET', query(p, o)) }), post: async (p, b) => ({ data: await nf.handle('POST', p, b) }), delete: async (p) => ({ data: await nf.handle('DELETE', p) }) };
  nf.see = (uuid, value, at = clock.now()) => nf.values.set(uuid, { value, at });
  nf.stored = (key) => (nf.keys.has(key) ? JSON.parse(Buffer.from(nf.keys.get(key), 'base64').toString('utf8')) : null);
  nf.serve = () => new Promise((done) => {
    const app = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => nf.handle(req.method, req.url, raw ? JSON.parse(raw) : undefined)
        .then((x) => [200, x], (e) => [(e.response && e.response.status) || 500, { message: e.message }])
        .then(([code, x]) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(x)); }));
    });
    app.listen(0, '127.0.0.1', () => done({ url: 'http://127.0.0.1:' + app.address().port, close: () => { app.closeAllConnections(); app.close(); } }));
  });
  return nf;
}

module.exports = { createDouble, point };
