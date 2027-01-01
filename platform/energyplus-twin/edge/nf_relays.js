// The relays as BACnet shows them: present value and priority array. Reads only; nf_outputs.js writes, and a package that only watches has no such file.
'use strict';

const { PAGE, fault, deviceOf, deviceText } = require('./nf_points.js');

const COMMAND_NAME = 'eplus-twin-output'; // the same name as in the page, so that only one of them can hold the outputs
const SETTLE_READS = 8;
const SETTLE_MS = 700;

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

module.exports = { COMMAND_NAME, UNREADABLE, readRelay, createOutputReads };
