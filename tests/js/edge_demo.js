// A packaged edge app in a browser, without a device: the page, the hook once a minute, and made readings for all of its points.
//
//   node tests/js/edge_demo.js PACKAGE [PORT]      then open the address that it prints
//
// The platform is the test double, the points are made, and nothing outside of this computer is asked but the twin server and the weather service
// that the package names. For a look at a package before it goes to a device, and for the pictures in the README.
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createDouble, point } = require('./nf_edge_double.js');

const root = path.resolve(process.argv[2]), port = Number(process.argv[3] || 5400), APP = '/api/v1/apps/energyplus-twin/hooks/thermostat', PAGE = '/api/v1/apps/static/energyplus-twin/';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const s = JSON.parse(fs.readFileSync(path.join(root, 'lib', 'settings.json'), 'utf8'));
const rows = [['zone_temp', s.zone], ['fan_call', s.fan], ['heat_call', s.heat], ['cool_call', s.cool], ...[...(s.weather || []), ...(s.sensors || [])].map((b) => [b.room ? 'room:' + b.id : b.id, b])].filter(([, b]) => b).map(([id, b]) => ({ id, real_point: b.name, real_unit: b.real_unit, pin: b.pin }));
const hook = require(path.join(root, 'hooks', 'edge_twin.js'));

const nf = createDouble({ points: rows.map((r, i) => ({ ...point((r.pin || {}).uuid || 'u' + i, r.real_point, (r.pin || {}).object || 'ai.' + i, 1, (r.pin || {}).unit || r.real_unit || ''), hpldata: { deviceAddress: { net: 0, adr: '', portId: 1, ...(r.pin ? { mac: r.pin.device.mac, deviceId: Number(r.pin.device.id) } : {}) } }, attrs: { device_id: String(r.pin ? r.pin.device.id : 1) } })) });
/** A made reading in °F, % or on/off, by the name of the point. */
function made(id, i, minute) {
  const slow = Math.sin(minute / 9 + i * 1.7), cold = i % 11 === 4;
  if (id.startsWith('status:')) return 1;
  if (/^(valve|damper):/.test(id)) return 35 + 25 * slow;
  if (/outdoor/.test(id)) return 31 + slow;
  if (id.startsWith('room:') || id === 'zone_temp') return (cold ? 68.5 : 71.6) + 0.9 * slow;
  return /hw|hot|heat|boiler/.test(id) ? 128 + 4 * slow : /supply_air/.test(id) ? 84 + 3 * slow : 56 + 2 * slow;
}
const see = () => rows.forEach((r, i) => nf.see(nf.points[i].uuid, made(r.id, i, Date.now() / 60000)));
const runs = [];
const run = (args) => { const r = { pid: String(runs.length + 1), state: 'STATE_RUNNING', args }; runs.unshift(r); see(); hook({ sdk: { http: nf.http, logEvent: () => {} }, args }).then((x) => { r.state = 'STATE_SUCCESS'; return x; }, (e) => { r.state = 'STATE_ERROR'; r.results = { all: { error: { message: e.message } } }; console.log(e.message); }); return r; };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), say = (code, type, body) => { res.writeHead(code, { 'Content-Type': type }); res.end(body); }, json = (x) => say(200, 'application/json', JSON.stringify(x));
  let raw = '';
  for await (const c of req) raw += c;
  if (url.pathname === APP && req.method === 'POST') return json({ pid: run(JSON.parse(raw)).pid });
  if (url.pathname === APP + '/runs') return json({ runs: runs.slice(0, 10) });
  if (url.pathname === '/api/v1/point/configkeys' && req.method === 'GET') return json(await nf.handle('GET', req.url));
  if (!url.pathname.startsWith(PAGE)) return url.pathname === '/' ? (res.writeHead(302, { Location: PAGE + 'index.html' }), res.end()) : say(404, 'text/plain', 'not here');
  const file = path.resolve(root, 'static', url.pathname.slice(PAGE.length));
  return file.startsWith(path.join(root, 'static') + path.sep) && fs.existsSync(file) ? say(200, TYPES[path.extname(file)] || 'application/octet-stream', fs.readFileSync(file)) : say(404, 'text/plain', 'not here');
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}${PAGE}index.html`));
run();
setInterval(() => run(), 60000);
setInterval(see, 5000);
