// The only file of the edge service that can command an output on Normal Framework. A package that only watches is built without it.
'use strict';

const { COMMAND_NAME, LAYER, fault, createOutputReads } = require('./nf_ports.js');
const status = (e) => e && e.response && e.response.status;

/** Real outputs. `allowed` is set by the program that is built, never by a setting: see hooks/edge_twin.js. */
function createOutputs(http, points, config, { allowed, ...options }) {
  const { point, ...reads } = createOutputReads(http, points, config, options);
  const guard = () => { if (!allowed) throw fault('field_disabled', 'real outputs are switched off in this version'); };
  return {
    ...reads, allowed,
    async start(seconds) {
      guard();
      try {
        const { data } = await http.post('/api/v2/command', { name: COMMAND_NAME, duration: seconds + 's' });
        return String(data.id);
      } catch (e) { if (status(e) === 409) return null; throw e; }
    },
    async extend(id, until) {
      guard();
      try { await http.post('/api/v2/command/' + id, { new_expiration: new Date(until).toISOString() }); return true; } catch (e) { if (status(e) === 404) return false; throw e; }
    },
    async cancel(id) { try { await http.delete('/api/v2/command/' + id); } catch (e) { if (status(e) !== 404) throw e; } }, // giving back is always allowed
    async write(id, role) {
      guard();
      const p = await point(role);
      const { data } = await http.post('/api/v2/command/write', { command_id: id, cancel_on_conflict: true, cancel_on_error: true, writes: [{ point: { uuid: p.uuid, layer: LAYER }, value: { real: 1 } }] });
      if (!data || (data.errors && data.errors.length) || !(data.writes && data.writes.length)) throw fault('write_refused', p.name + ' did not take the command: ' + String((data && data.errors && data.errors[0] && data.errors[0].error && data.errors[0].error.message) || 'no confirmation'));
    },
    async clear(id, role) {
      const p = await point(role);
      const { data } = await http.post('/api/v2/command/clear', { command_id: id, clears: [{ point: { uuid: p.uuid, layer: LAYER } }] });
      if (data && data.errors && data.errors.length) throw fault('release_refused', p.name + ' was not released');
    },
  };
}

module.exports = { createOutputs };
