// What the edge service says about its device. Files are made; the packaged hook gets none of them from the network.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createHealth, LEAST_MB } = require(path.resolve(__dirname, '..', '..', 'energyplus-twin', 'edge', 'health.js'));
const { device } = require('./edge_device.js');

const clock = { now: () => 1000 };
const files = (available, more = {}) => ({ '/proc/meminfo': `MemTotal:         945364 kB\nMemFree:           61000 kB\nMemAvailable:     ${available} kB\nSwapTotal:        102396 kB\nSwapFree:          92396 kB\n`, '/proc/loadavg': '0.52 0.44 0.40 1/210 4242\n', '/sys/class/thermal/thermal_zone0/temp': '53692\n', ...more });
const look = (f) => createHealth({ clock, cores: 4, read: (p) => { if (!(p in f)) throw new Error('ENOENT ' + p); return f[p]; } }).look();

test('available memory counts, not free memory', () => {
  const h = look(files(300000));
  assert.deepEqual([h.available_mb, h.total_mb, h.swap_used_mb, h.load_1min, h.cores, h.temperature_c, h.state], [293, 923, 10, 0.52, 4, 53.7, 'ok']);
});
test('below 120 MB it says low, and what can not be read is not good', () => {
  assert.equal(look(files(LEAST_MB * 1024 - 1024)).state, 'low');
  assert.equal(look(files(LEAST_MB * 1024)).state, 'tight');
  const none = look({});
  assert.deepEqual([none.available_mb, none.load_1min, none.temperature_c, none.state], [null, null, null, 'unknown']);
  assert.match(none.text, /ENOENT/);
});
test('the service passes it on, and one that throws stops nothing', async () => {
  const d = device();
  await d.ready();
  const good = await d.instance({ instance: 'i1', health: createHealth({ clock: d.clock, cores: 4, read: (p) => files(200000)[p] }) });
  const seen = await d.minute(1, { by: good });
  assert.equal(seen.health.available_mb, 195);
  assert.equal(seen.field_outputs, false);
  const bad = await d.instance({ instance: 'i1', health: { look() { throw new Error('no files here'); } } });
  const after = await d.minute(1, { by: bad });
  assert.deepEqual([after.health.state, after.health.text], ['unknown', 'no files here']);
  assert.equal(after.steps.heat[0].state, 'ok');
});
