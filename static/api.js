// NF access for the page. Same-origin /api/v1/* calls, the same hook pattern as the Open-FDD NF app:
// POST /api/v1/apps/<app>/hooks/<hook> starts a run, the answer is read from that run's results.
// Reads only, except the admin hook actions an operator clicks (abort, retry, acknowledge, trigger edits).
// Browser global NfftApi.
(function (root) {
  'use strict';

  const DEFAULT_APP = 'nf-hvac-functional-test';

  function appId() {
    const match = /\/api\/v1\/apps\/static\/([^/]+)\//.exec(root.location ? root.location.pathname : '');
    return match ? decodeURIComponent(match[1]) : DEFAULT_APP;
  }

  /**
   * @param {string} path
   * @param {any} [body]
   * @param {string} [method]
   * @param {AbortSignal|null} [signal]
   */
  async function api(path, body, method, signal) {
    const init = { method: method || (body === undefined ? 'GET' : 'POST'), credentials: 'same-origin', headers: /** @type {Record<string, string>} */ ({}), signal: signal || undefined };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      /** @type {any} */ (init).body = JSON.stringify(body);
    }
    const reply = await fetch(path, /** @type {RequestInit} */ (init));
    if (!reply.ok) throw new Error(`${path} -> HTTP ${reply.status}`);
    const text = await reply.text();
    return text ? JSON.parse(text) : {};
  }

  /**
   * The hook's answer: a group's return value, or the last JSON event message.
   * @param {any} run
   */
  function answerOf(run) {
    const groups = Object.values((run && run.results) || {});
    for (const group of groups) {
      const typed = /** @type {any} */ (group);
      for (const key of ['returnValue', 'return_value', 'result', 'value']) {
        const raw = typed && typed[key];
        if (raw && typeof raw === 'object') return raw;
        if (typeof raw === 'string' && raw.trim().startsWith('{')) return JSON.parse(raw);
      }
    }
    const events = groups.flatMap((g) => /** @type {any} */ (g).events || []);
    const last = [...events].reverse().find((e) => typeof e.message === 'string' && e.message.trim().startsWith('{'));
    if (last) return JSON.parse(last.message);
    return null;
  }

  /**
   * Start a hook of any app on this NF and wait for its answer. StartHook arguments are a string map.
   * @param {string} app
   * @param {string} hook
   * @param {Record<string, any>} args
   * @param {{ signal?: AbortSignal|null, polls?: number }} [opts]
   */
  async function callAppHook(app, hook, args, opts = {}) {
    const id = encodeURIComponent(app);
    const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
    const started = await api(`/api/v1/apps/${id}/hooks/${hook}`, body, undefined, opts.signal);
    const pid = started.pid;
    for (let i = 0; i < (opts.polls || 30); i += 1) {
      await new Promise((ok) => setTimeout(ok, i === 0 ? 300 : 700));
      if (opts.signal && opts.signal.aborted) throw new Error(`${app} ${hook} hook: aborted`);
      const runs = (await api(`/api/v1/apps/${id}/hooks/${hook}/runs?page_size=5&include_results=true&include_logs=true`, undefined, undefined, opts.signal)).runs || [];
      const run = runs.find((/** @type {any} */ r) => r.pid === pid);
      if (!run || ['STATE_RUNNING', 'STATE_ENQUEUED', 'STATE_SCHEDULED'].includes(run.state)) continue;
      const answer = answerOf(run);
      if (!answer) throw new Error(`${hook} hook ended ${run.state} without an answer`);
      return answer;
    }
    throw new Error(`${hook} hook is still running`);
  }

  /**
   * One of this app's own hooks.
   * @param {string} hook
   * @param {Record<string, any>} args
   */
  function callHook(hook, args) {
    return callAppHook(appId(), hook, args);
  }

  /** Every record of a point/query, with Open-FDD's pager (static/vendor/open-fdd/paging.js). */
  function queryAll(/** @type {any} */ body) {
    const pager = /** @type {any} */ (root).OfddPaging;
    if (!pager) throw new Error('paging.js not loaded');
    return pager.pageAll((/** @type {any} */ p) => api('/api/v1/point/query', { ...body, ...p }), { key: 'points', what: 'point/query' });
  }

  /**
   * @param {string} action
   * @param {any} [payload]
   */
  function admin(action, payload) {
    return callHook('admin', { action, payload: payload || {} });
  }

  function createLive() {
    return {
      kind: 'live',
      now: () => Date.now(),
      status: () => admin('status'),
      trigger: (/** @type {string} */ op, /** @type {any} */ payload) => admin('trigger', { ...(payload || {}), op }),
      planPreview: (/** @type {any} */ payload) => admin('plan_preview', payload || {}),
      /** Per-site equipment scope (get, set). Changes the scope file only; writes no point. */
      scope: (/** @type {string} */ op, /** @type {any} */ payload) => admin('scope', { ...(payload || {}), op }),
      target: () => admin('target'),
      /** EnergyPlus model IDF from the co-sim worker via the admin hook (op info or idf). Read only. */
      cosimModel: (/** @type {string} */ op, /** @type {any} */ payload) => admin('cosim_model', { ...(payload || {}), op }),
      /** One of this app's deployed files as text (the State machine code viewer). Read only. */
      async appFile(/** @type {string} */ file) {
        const body = await api(`/api/v1/apps/${encodeURIComponent(appId())}/files/${String(file).replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`);
        const data = body && typeof body.data === 'string' ? body.data : '';
        const bin = root.atob(data);
        return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
      },
      start: (/** @type {any} */ payload) => admin('start', payload || {}),
      abort: (/** @type {any} */ payload) => admin('abort', payload || {}),
      retryRelease: () => admin('retry_release'),
      acknowledge: () => admin('acknowledge'),
      async commands() {
        const body = await api('/api/v2/command');
        return (body.commands || []).filter((/** @type {any} */ c) => String(c.name || '').startsWith('ftest-'));
      },
      async schedules() {
        const body = await api('/api/v1/schedules?pageOffset=0&pageSize=200&hideEmpty=false');
        return (body.schedules || []).map((/** @type {any} */ s) => ({ uuid: s.uuid, name: s.name || s.uuid }));
      },
      schedule: (/** @type {string} */ uuid) => api(`/api/v1/schedules/${encodeURIComponent(uuid)}`),
      // Read-only: discover an installed app with an rdf hook (open-fdd, open-fdd-lite, or any other), then fall back.
      async openFddHook(/** @type {string} */ hook, /** @type {Record<string, string>} */ args, /** @type {any} */ o) {
        const helper = /** @type {any} */ (root).NfftRdfSource;
        const preferred = (helper && helper.PREFERRED) || ['open-fdd', 'open-fdd-lite'];
        /** @type {string[]} */
        let ids = preferred.filter((id) => id !== appId());
        try {
          const body = await api('/api/v1/apps', undefined, undefined, o && o.signal);
          if (helper && typeof helper.rdfAppIds === 'function') ids = helper.rdfAppIds(body.applications || [], appId());
        } catch {
          /* listing failed: still try the well-known Open-FDD app ids */
        }
        /** @type {any} */
        let last = new Error('no rdf hook on this station');
        for (const id of ids) {
          try {
            return await callAppHook(id, hook, args, { signal: o && o.signal, polls: 12 });
          } catch (err) {
            last = err;
          }
        }
        throw last;
      },
      queryAll,
      async hookRuns(/** @type {string} */ hook) {
        const app = encodeURIComponent(appId());
        const body = await api(`/api/v1/apps/${app}/hooks/${hook}/runs?page_size=15`);
        return body.runs || [];
      },
    };
  }

  root.NfftApi = { appId, answerOf, createLive, callAppHook, queryAll };
})(globalThis);
