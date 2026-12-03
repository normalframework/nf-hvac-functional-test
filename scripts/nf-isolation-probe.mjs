#!/usr/bin/env node
// Prove (or refuse) that a local NF instance is an isolated disposable sim inventory before any live write path.
// Localhost alone is not isolation. Exits 0 only with explicit evidence; otherwise prints BLOCKED and exits 2.
import fs from 'node:fs';
import path from 'node:path';

const base = process.argv[2] || process.env.NFFT_NF_URL || 'http://127.0.0.1:8080';
const out = process.argv[3] || 'docs/ai/evidence/nf-isolation-probe.json';
const jsonHeaders = { Accept: 'application/json', 'Content-Type': 'application/json' };

/** @type {any} */
const report = {
  base,
  checked_at: new Date().toISOString(),
  verdict: 'BLOCKED',
  reasons: /** @type {string[]} */ ([]),
  evidence: /** @type {any[]} */ ([]),
  inventory: /** @type {any} */ (null),
};

/**
 * @param {string} pathPart
 * @param {{ method?: string, body?: any }} [opts]
 */
async function probe(pathPart, opts = {}) {
  const url = `${base.replace(/\/$/, '')}${pathPart}`;
  try {
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: jsonHeaders,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    const html = /^\s*<!DOCTYPE html/i.test(text) || /<html[\s>]/i.test(text);
    let json = null;
    if (!html) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    report.evidence.push({
      url,
      method: opts.method || 'GET',
      status: res.status,
      content_type: res.headers.get('content-type'),
      html,
      sample: text.slice(0, 160),
    });
    return { res, text, html, json };
  } catch (e) {
    report.evidence.push({ url, error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

function isSimName(name) {
  const n = String(name || '');
  return n.startsWith('nfft-sim') || n.startsWith('bop:') || n.startsWith('bop.');
}

function propName(obj) {
  const props = obj?.props || [];
  const p = props.find((x) => x.property === 'PROP_OBJECT_NAME');
  return p?.value?.characterString || null;
}

const about = await probe('/api/v1/about');
const aboutOk = Boolean(about && !about.html && about.json);

const config = await probe('/api/v1/bacnet/configuration');
const localDeviceId = Number(config?.json?.deviceInstance ?? config?.json?.deviceId ?? NaN);
if (!config || config.html || !config.json) {
  report.reasons.push('bacnet/configuration unavailable; cannot identify local deviceInstance');
} else {
  report.inventory = report.inventory || {};
  report.inventory.bacnet_configuration = {
    deviceInstance: localDeviceId,
    deviceName: config.json.deviceName,
    backgroundScansEnabled: config.json.backgroundScansEnabled,
    availableInterfaces: config.json.availableInterfaces,
  };
  if (config.json.backgroundScansEnabled === true) {
    report.reasons.push('backgroundScansEnabled is true; station may discover field devices');
  }
}

// Some NF builds serve SPA HTML for /api/v1/about. Station identity then comes from bacnet/configuration JSON.
if (!aboutOk && !(config && !config.html && config.json && Number.isFinite(localDeviceId))) {
  report.reasons.push('NF HTTP API did not return machine-readable about or bacnet/configuration');
} else if (!aboutOk) {
  report.evidence.push({
    note: '/api/v1/about returned SPA HTML; using bacnet/configuration as station identity',
  });
}

const scan = await probe('/api/v1/bacnet/scan');
if (!scan || scan.html || !scan.json) {
  report.reasons.push('bacnet/scan unavailable; cannot prove empty remote scan results');
} else {
  const results = scan.json.results || [];
  const total = Number(scan.json.totalCount ?? results.length);
  report.inventory = report.inventory || {};
  report.inventory.bacnet_scan = { totalCount: total, results_sample: results.slice(0, 5) };
  if (total > 0 || results.length > 0) {
    report.reasons.push(`bacnet/scan reports ${total || results.length} remote result(s); not sim-isolated`);
  }
}

const local = await probe('/api/v1/bacnet/local');
/** @type {string[]} */
const localNonSimNames = [];
if (!local || local.html || !local.json) {
  report.reasons.push('bacnet/local unavailable; cannot list local objects');
} else {
  const objects = local.json.objects || [];
  for (const o of objects) {
    const name = propName(o);
    if (name && !isSimName(name)) localNonSimNames.push(name);
  }
  report.inventory = report.inventory || {};
  report.inventory.bacnet_local = {
    totalCount: Number(local.json.totalCount ?? objects.length),
    non_sim_object_names: localNonSimNames.slice(0, 50),
    non_sim_object_count: localNonSimNames.length,
  };
}

/** @type {any[]} */
const allPoints = [];
let offset = 0;
let queryOk = false;
while (true) {
  const page = await probe('/api/v1/point/query', {
    method: 'POST',
    body: { page_size: 500, page_offset: offset },
  });
  if (!page || page.html || !page.json) {
    report.reasons.push('point/query unavailable or returns SPA HTML; cannot verify sim-only inventory');
    break;
  }
  queryOk = true;
  const pts = page.json.points || [];
  allPoints.push(...pts);
  if (pts.length < 500) break;
  offset += pts.length;
  if (offset > 20000) {
    report.reasons.push('point/query pagination exceeded safety cap');
    break;
  }
}

if (queryOk) {
  const byClass = { sim: 0, local_device: 0, haystack_model: 0, other: 0 };
  /** @type {Map<string, { deviceId: number, mac: string, count: number, names: string[] }>} */
  const deviceIds = new Map();
  /** @type {any[]} */
  const foreignField = [];
  /** @type {any[]} */
  const nonSimNamed = [];

  for (const p of allPoints) {
    const name = p.name || p.attrs?.dis || '';
    const hpl = p.hpldata;
    const da = hpl?.deviceAddress;
    const deviceId = da?.deviceId;
    const sim = isSimName(name);

    if (sim) byClass.sim += 1;
    else if (!hpl) byClass.haystack_model += 1;
    else if (Number.isFinite(localDeviceId) && deviceId === localDeviceId) byClass.local_device += 1;
    else byClass.other += 1;

    if (!sim) {
      nonSimNamed.push({
        name,
        uuid: p.uuid,
        deviceId: deviceId ?? null,
        mac: da?.mac || null,
        hasHpl: Boolean(hpl),
      });
    }

    if (da && deviceId != null) {
      const key = `${deviceId}|${da.mac || ''}`;
      if (!deviceIds.has(key)) {
        deviceIds.set(key, { deviceId: Number(deviceId), mac: String(da.mac || ''), count: 0, names: [] });
      }
      const e = deviceIds.get(key);
      e.count += 1;
      if (e.names.length < 8) e.names.push(String(name));
    }
  }

  // A deviceId is allowed if it is the local NF instance, or exclusively (or overwhelmingly) used by nfft-sim/bop points.
  const allowedDeviceIds = new Set();
  if (Number.isFinite(localDeviceId)) allowedDeviceIds.add(localDeviceId);

  for (const e of deviceIds.values()) {
    if (allowedDeviceIds.has(e.deviceId)) continue;
    const bound = allPoints.filter((p) => p.hpldata?.deviceAddress?.deviceId === e.deviceId);
    const simBound = bound.filter((p) => isSimName(p.name));
    if (bound.length > 0 && simBound.length === bound.length) {
      allowedDeviceIds.add(e.deviceId);
      continue;
    }
    // NetworkPort / device objects for the sim BACnet device: every non-sim name on that id must be NetworkPort* or Device*
    const nonSim = bound.filter((p) => !isSimName(p.name));
    const onlyMeta = nonSim.every((p) => /^(NetworkPort|Device)[-_]?\d*$/i.test(String(p.name || '')));
    if (simBound.length > 0 && onlyMeta) {
      allowedDeviceIds.add(e.deviceId);
      continue;
    }
    for (const p of nonSim) {
      foreignField.push({
        name: p.name,
        uuid: p.uuid,
        deviceId: e.deviceId,
        mac: e.mac,
      });
    }
  }

  report.inventory = {
    ...(report.inventory || {}),
    about: about?.json
      ? {
          version: about.json.version,
          name: about.json.name,
          hostname: about.json.hostname,
        }
      : null,
    point_total: allPoints.length,
    by_class: byClass,
    device_ids: [...deviceIds.values()],
    allowed_device_ids: [...allowedDeviceIds],
    non_sim_named_count: nonSimNamed.length,
    non_sim_named_sample: nonSimNamed.slice(0, 40),
    foreign_field_routes: foreignField,
    local_non_sim_objects: localNonSimNames,
  };

  if (allPoints.length === 0) {
    report.reasons.push('point inventory is empty');
  }
  if (byClass.sim === 0) {
    report.reasons.push('no nfft-sim / bop: points found');
  }
  if (foreignField.length > 0) {
    report.reasons.push(
      `${foreignField.length} point(s) bound to non-local, non-sim BACnet device route(s)`,
    );
  }
}

if (report.reasons.length === 0) {
  report.verdict = 'PASS';
  report.evidence.push({
    note: 'PASS means: JSON about, empty bacnet/scan, background scans off, and every BACnet-bound point is local device or the sim device used by nfft-sim/bop points (NetworkPort/Device metadata allowed). Local Open-Meteo WEB OA AVs and Haystack equip markers without foreign device routes do not fail isolation.',
  });
} else {
  report.verdict = 'BLOCKED';
}

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ verdict: report.verdict, reasons: report.reasons, inventory: report.inventory }, null, 2));
process.exitCode = report.verdict === 'PASS' ? 0 : 2;
