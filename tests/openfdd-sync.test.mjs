// Shared page files copied from Open-FDD v5.0.22 (commit 634b2dc648f1fecfb53aeff19567e8eb0a146a76).
// They must stay byte for byte, so this page looks and converts units like Open-FDD does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url));
const sha = (p) => createHash('sha256').update(read(p)).digest('hex');

const PINS = {
  'static/vendor/open-fdd/units.js': 'b501e9568f36b843ee47dbef33a384b7cc1a855bd0b8be885395d705a34ccef3',
  'static/vendor/open-fdd/theme.js': '8d71367deb5424e88ed21424ec10d43259da64c051e0252e2a0b74b400bcdb75',
  'static/base.css': '2c9fd64599e5d77deae30b95b618d219abdffc9d9099b715fc372168e4de5220',
  'static/theme-init.js': '73648eb1f6f511dcef64110b7bec9f30049594ec003a6abfbc3eeba2a5d38f1a',
  'static/echarts-global.js': 'c6f8f9ab19d840690866dbc6195c2fe4ba633daa8dee9ac00271d40f7aa4959e',
  'static/vendor/echarts.esm.min.js': '28515f26aa57f87eb1e4ed4eb446927eaf329b5f5e02b4bfd4b0264fea40d1da',
};

test('Open-FDD v5.0.22 page files are vendored unmodified', () => {
  for (const [p, h] of Object.entries(PINS)) assert.equal(sha(p), h, p);
});

test('the hooks use the same Open-FDD unit table as the page', () => {
  assert.equal(sha('vendor/open-fdd/units.js'), PINS['static/vendor/open-fdd/units.js']);
});

test('every local script and stylesheet the page loads exists, including the Open-FDD files', () => {
  const html = read('static/index.html').toString();
  const refs = [...html.matchAll(/(?:src|href)="([^"#:?]+\.(?:js|css))"/g)].map((m) => 'static/' + m[1].replace(/^\.\//, ''));
  assert.ok(refs.includes('static/vendor/open-fdd/units.js') && refs.includes('static/vendor/open-fdd/theme.js'));
  for (const r of refs) assert.ok(existsSync(new URL('../' + r, import.meta.url)), r + ' is loaded by index.html but missing');
  for (const p of ['vendor/open-fdd/units.js', 'vendor/open-fdd/LICENSE', 'static/demo-acme.json']) assert.ok(existsSync(new URL('../' + p, import.meta.url)), p);
});
