// Scope tab: per-equipment enable flags for optimization sequences and functional tests (core/scope.js, browser copy
// static/scope-core.js as NfScope). A checkbox tree, system > equipment > zone, built from the NF model the page reads.
// Default OFF. Live: read and changed through the admin hook (`scope` action), stored per site in the app state folder;
// no point is written. Demo: stored in this browser only. Also exports the header indicator text.
// Browser global NfScopeView.
(function (root) {
  'use strict';

  const g = /** @type {any} */ (root);
  const DEMO_KEY = 'nf-scope-demo';
  const LABEL = { optimization: 'Optimization', functional_test: 'Functional test' };
  const KIND = { ahu: 'Air handler', zone: 'Zone', plant: 'Plant', chiller_plant: 'Chiller plant', boiler_plant: 'Boiler plant', chiller: 'Chiller', boiler: 'Boiler', cooling_tower: 'Cooling tower', pump: 'Pump', heat_pump: 'Heat pump', radiant: 'Radiant', other: 'Equipment' };

  /**
   * Scope items from the overview model (static/overview-model.js): air handlers and plants are systems, boxes hang
   * off their air handler (airRef), plant equipment off its plant (plantRef). Weather and other site rows are skipped.
   * @param {any} m
   */
  function treeFromOverview(m) {
    const S = g.NfScope;
    if (!m) return S.buildTree([]);
    /** @type {any[]} */
    const items = [];
    for (const a of m.ahus || []) items.push({ id: a.id, kind: 'ahu', parent: null, label: a.label });
    for (const [ahuId, boxes] of Object.entries(m.servedBy || {})) {
      for (const b of /** @type {any[]} */ (boxes)) items.push({ id: b.id, kind: 'zone', parent: ahuId || null, label: b.label });
    }
    const plantIds = new Set((m.plants || []).map((/** @type {any} */ p) => p.id));
    for (const p of m.plants || []) {
      const kind = S.kindOfMarkers(p.markers || []);
      items.push({ id: p.id, kind: kind === 'other' ? 'plant' : kind, parent: p.plantRef && plantIds.has(p.plantRef) ? p.plantRef : null, label: p.label });
    }
    return S.buildTree(items);
  }

  /**
   * Holds the site's scope for the page and tells views when it changes.
   * @param {{ api: any, demo: boolean }} o
   */
  function createController(o) {
    const S = g.NfScope;
    let scope = S.emptyScope();
    /** @type {string|null} */
    let error = null;
    let loaded = false;
    /** @type {Array<() => void>} */
    const listeners = [];
    const emit = () => { for (const fn of listeners) { try { fn(); } catch { /* a view error must not stop the others */ } } };
    const demoGet = () => { try { return S.normalize(JSON.parse(root.localStorage.getItem(DEMO_KEY) || 'null')); } catch { return S.emptyScope(); } };
    const call = async (/** @type {string} */ op, /** @type {any} */ payload) => {
      if (o.demo || !o.api.scope) {
        if (op === 'get') return { ok: true, scope: demoGet() };
        const next = S.setFlags(demoGet(), payload.changes, undefined, new Date().toISOString());
        try { root.localStorage.setItem(DEMO_KEY, JSON.stringify(next)); } catch { /* private mode: keep in memory */ }
        return { ok: true, scope: next };
      }
      return o.api.scope(op, payload);
    };
    return {
      get: () => scope,
      loaded: () => loaded,
      error: () => error,
      demo: o.demo,
      onChange(/** @type {() => void} */ fn) { listeners.push(fn); },
      async load() {
        try {
          const r = await call('get', {});
          if (r && r.ok) { scope = S.normalize(r.scope); error = null; } else error = (r && r.code) || 'scope_unavailable';
        } catch (e) { error = String(/** @type {any} */ (e).message || e); }
        loaded = true;
        emit();
      },
      /** @param {Array<{ id: string, cls: string, on: boolean }>} changes */
      async set(changes) {
        try {
          const r = await call('set', { changes });
          if (r && r.ok) { scope = S.normalize(r.scope); error = null; } else error = (r && r.code) || 'scope_unavailable';
        } catch (e) { error = String(/** @type {any} */ (e).message || e); }
        emit();
      },
    };
  }

  /** Header text: what each class may act on. @param {any} scope @param {any} tree */
  function indicator(scope, tree) {
    const s = g.NfScope.summary(scope, tree);
    return { text: `Scope · optimization ${s.optimization}/${s.total} · functional test ${s.functional_test}/${s.total}`, any: s.optimization + s.functional_test > 0, summary: s };
  }

  /**
   * @param {{ host: HTMLElement, feed: any, ctl: any }} o
   */
  function mount(o) {
    const d = g.NfftDom;
    const S = g.NfScope;
    let on = false;

    /** @param {any} tree @param {string} id @param {string} cls */
    function state(tree, id, cls) {
      const why = S.whyNot(o.ctl.get(), tree, id, cls);
      if (!why) return d.el('span', { class: 'pill scope-on', text: 'in scope' });
      if (why.startsWith('parent_not_enabled')) return d.el('span', { class: 'pill scope-parent', text: 'parent off' });
      return d.el('span', { class: 'pill scope-off', text: 'off' });
    }

    /** @param {any} tree @param {string} id @param {number} depth */
    function row(tree, id, depth) {
      const n = tree.nodes.get(id);
      const box = (/** @type {'optimization'|'functional_test'} */ cls) => d.el('input', {
        type: 'checkbox', checked: S.selfFlag(o.ctl.get(), id, cls), 'aria-label': `${LABEL[cls]} for ${n.label}`,
        onchange: (/** @type {any} */ e) => o.ctl.set([{ id, cls, on: e.target.checked }]),
      });
      return d.el('tr', {},
        d.el('td', { class: `scope-name d${Math.min(depth, 3)}`, text: n.label, title: n.id }),
        d.el('td', { class: 'muted', text: /** @type {any} */ (KIND)[n.kind] || n.kind }),
        d.el('td', {}, box('optimization'), ' ', state(tree, id, 'optimization')),
        d.el('td', {}, box('functional_test'), ' ', state(tree, id, 'functional_test')));
    }

    /** @param {any} tree @param {string} rootId */
    function branch(tree, rootId) {
      const n = tree.nodes.get(rootId);
      const all = [rootId, ...S.descendants(tree, rootId)];
      /** @param {string} cls @param {boolean} v */
      const bulk = (cls, v) => d.el('button', { type: 'button', class: 'btn', text: `${LABEL[/** @type {'optimization'} */ (cls)]}: all ${v ? 'on' : 'off'}`, onclick: () => o.ctl.set(all.map((id) => ({ id, cls, on: v }))) });
      /** @type {HTMLElement[]} */
      const rows = [];
      const walk = (/** @type {string} */ id, /** @type {number} */ depth) => { rows.push(row(tree, id, depth)); for (const c of tree.nodes.get(id).children) walk(c, depth + 1); };
      walk(rootId, 0);
      const counts = (/** @type {string} */ cls) => all.filter((id) => S.isEnabled(o.ctl.get(), tree, id, cls)).length;
      return d.el('details', { class: 'scope-branch', open: all.length <= 80 },
        d.el('summary', {}, d.el('b', { text: n.label }), d.el('span', { class: 'muted', text: ` ${/** @type {any} */ (KIND)[n.kind] || n.kind} · ${all.length - 1} below · optimization ${counts('optimization')}/${all.length} · functional test ${counts('functional_test')}/${all.length}` })),
        d.el('div', { class: 'pc-bar' }, bulk('optimization', true), bulk('optimization', false), bulk('functional_test', true), bulk('functional_test', false)),
        d.el('table', { class: 'op-table scope-table' },
          d.el('thead', {}, d.el('tr', {}, d.el('th', { text: 'Equipment' }), d.el('th', { text: 'Kind' }), d.el('th', { text: 'Optimization' }), d.el('th', { text: 'Functional test' }))),
          d.el('tbody', {}, ...rows)));
    }

    function render() {
      const m = o.feed.model();
      const head = d.el('h2', {}, 'Equipment scope', d.el('span', { class: 'hint', text: 'what each kind of hook may act on · default off · stored per site' }));
      if (!m) { d.fill(o.host, d.el('div', { class: 'panel' }, head, d.el('p', { class: 'muted', text: 'Reading the NF model…' }))); return; }
      const tree = treeFromOverview(m);
      const ind = indicator(o.ctl.get(), tree);
      const where = o.ctl.demo ? 'Demo mode: stored in this browser only; nothing is sent to a station.' : 'Stored per site in the app state folder (scope.json) through the admin hook. Changing scope writes no point.';
      const err = o.ctl.error() ? d.el('p', { class: 'banner bad-banner', text: `Scope could not be read or saved (${o.ctl.error()}). Treat everything as out of scope.` }) : null;
      d.fill(o.host, d.el('div', { class: 'panel' }, head,
        d.el('p', { class: 'hint', text: `Hooks act only on equipment that is ticked and whose parent is ticked: a box under an air handler that is not enabled is left out of air-handler sequences, and trim and respond counts requests only from enabled zones. Everything out of scope stays on its existing local control. ${where}` }),
        err,
        d.el('p', {}, d.el('span', { class: `pill ${ind.any ? 'scope-on' : 'scope-off'}`, text: ind.text })),
        ...tree.roots.map((/** @type {string} */ id) => branch(tree, id))));
    }

    o.ctl.onChange(() => { if (on) render(); });
    return {
      activate() { if (on) return; on = true; Promise.resolve(o.feed.ensure()).then(() => { if (on) render(); }, () => { if (on) render(); }); },
      deactivate() { on = false; },
      render,
    };
  }

  g.NfScopeView = { mount, createController, indicator, treeFromOverview };
})(globalThis);
