// GENERATED browser copy of hooks/lib/core/scope.js. Do not edit here: edit the source and run `npm run sync:browser`.
// The page cannot load from hooks/, so this file is the only reason the code exists twice; a test keeps them identical.
/**
 * Per-equipment scope: which items of the NF data model each class of hook may act on.
 *
 * Every item (plant, chiller, boiler, tower, pump, heat pump, air handler, VAV box, radiant or other zone) carries
 * two flags, `optimization` and `functional_test`. Both default to OFF. The flags are stored per site (the app state folder on
 * the station, see scope_store.js), never in code. An item is in scope only when its own flag and the flag of every
 * ancestor in the tree are on: a VAV box under an air handler that is not enabled is out of scope for that class even
 * when the box itself is ticked. Out-of-scope equipment is left to its existing local control; hooks do not read it
 * as an input to a sequence and do not write it.
 *
 * Each item may also carry `tuning`: numeric overrides of an app's defaults for that item, applied by the per-site
 * adapter with resolveTuning(). Only keys the app's defaults already define are accepted.
 *
 * Pure functions, no I/O. CommonJS for hooks and tests; browser global NfScope (generated copy in static/).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else /** @type {any} */ (root).NfScope = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CLASSES = Object.freeze(['optimization', 'functional_test']);
  const MAX_ITEMS = 5000;
  const MAX_TUNING_KEYS = 32;
  const ID = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;
  const KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

  /** @typedef {{ optimization: boolean, functional_test: boolean, tuning?: Record<string, number> }} ScopeItem */
  /** @typedef {{ version: 1, items: Record<string, ScopeItem>, updated_at?: string|null }} Scope */
  /** @typedef {{ id: string, kind: string, parent: string|null, label?: string }} TreeInput */
  /** @typedef {{ id: string, kind: string, parent: string|null, label: string, children: string[] }} TreeNode */
  /** @typedef {{ nodes: Map<string, TreeNode>, roots: string[] }} Tree */

  /** @returns {Scope} */
  function emptyScope() { return { version: 1, items: {}, updated_at: null }; }

  /** @param {unknown} c */
  function checkClass(c) {
    if (!CLASSES.includes(String(c))) throw new Error(`unknown scope class: ${String(c)}`);
    return /** @type {'optimization'|'functional_test'} */ (c);
  }

  /** @param {unknown} raw @returns {Record<string, number>|undefined} */
  function cleanTuning(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    /** @type {Record<string, number>} */
    const out = {};
    for (const [k, v] of Object.entries(raw).slice(0, MAX_TUNING_KEYS)) {
      if (KEY.test(k) && typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return Object.keys(out).length ? out : undefined;
  }

  /**
   * A well-formed scope from stored or posted JSON. Unknown fields, bad ids and non-boolean flags are dropped, so a
   * damaged file reads as OFF, never as ON.
   * @param {unknown} raw @returns {Scope}
   */
  function normalize(raw) {
    const scope = emptyScope();
    const src = raw && typeof raw === 'object' ? /** @type {any} */ (raw) : {};
    const items = src.items && typeof src.items === 'object' && !Array.isArray(src.items) ? src.items : {};
    for (const [id, item] of Object.entries(items).slice(0, MAX_ITEMS)) {
      if (!ID.test(id) || !item || typeof item !== 'object') continue;
      const it = /** @type {any} */ (item);
      /** @type {ScopeItem} */
      const clean = { optimization: it.optimization === true, functional_test: it.functional_test === true };
      const tuning = cleanTuning(it.tuning);
      if (tuning) clean.tuning = tuning;
      if (clean.optimization || clean.functional_test || clean.tuning) scope.items[id] = clean;
    }
    scope.updated_at = typeof src.updated_at === 'string' ? src.updated_at : null;
    return scope;
  }

  /**
   * Build the tree from flat items. Unknown parents make the item a root; cycles are broken at the repeated item.
   * @param {TreeInput[]} items @returns {Tree}
   */
  function buildTree(items) {
    /** @type {Map<string, TreeNode>} */
    const nodes = new Map();
    for (const it of items || []) {
      if (!it || !it.id || nodes.has(it.id)) continue;
      nodes.set(it.id, { id: it.id, kind: it.kind || 'other', parent: it.parent || null, label: it.label || it.id, children: [] });
    }
    for (const n of nodes.values()) {
      if (n.parent && (!nodes.has(n.parent) || n.parent === n.id)) n.parent = null;
    }
    for (const n of nodes.values()) {
      const seen = new Set([n.id]);
      let p = n.parent;
      while (p) {
        if (seen.has(p)) { n.parent = null; break; }
        seen.add(p);
        const pn = nodes.get(p);
        p = pn ? pn.parent : null;
      }
    }
    const roots = [];
    for (const n of nodes.values()) {
      if (n.parent) /** @type {TreeNode} */ (nodes.get(n.parent)).children.push(n.id);
      else roots.push(n.id);
    }
    return { nodes, roots };
  }

  /**
   * Tree from a validated site config: air handlers and plants are roots, `serves` makes children.
   * @param {{ equipment?: Array<{ id: string, type: string, serves?: string[] }> }} config @returns {Tree}
   */
  function treeFromConfig(config) {
    const eq = config && Array.isArray(config.equipment) ? config.equipment : [];
    /** @type {Record<string, string>} */
    const parent = {};
    for (const e of eq) for (const c of e.serves || []) if (!parent[c]) parent[c] = e.id;
    return buildTree(eq.map((e) => ({ id: e.id, kind: e.type, parent: parent[e.id] || null })));
  }

  /** Parent reference of a Haystack equipment record, most specific first. @param {any} a */
  function parentRefOf(a) {
    return a.airRef || a.isFedBy || a.chilledWaterPlantRef || a.hotWaterPlantRef || a.condenserWaterPlantRef || a.steamPlantRef || a.plantRef || null;
  }

  /** @param {string[]} m */
  function kindOfMarkers(m) {
    const has = (/** @type {string} */ x) => m.includes(x);
    if (has('chilledWaterPlant') || (has('plant') && has('chilled'))) return 'chiller_plant';
    if (has('hotWaterPlant') || (has('plant') && has('hot'))) return 'boiler_plant';
    if (has('plant')) return 'plant';
    if (has('chiller')) return 'chiller';
    if (has('boiler')) return 'boiler';
    if (has('coolingTower')) return 'cooling_tower';
    if (has('pump')) return 'pump';
    if (has('ahu') || has('rtu') || has('doas')) return 'ahu';
    if (has('heatPump')) return 'heat_pump';
    if (has('radiantEquip')) return 'radiant';
    if (has('vav') || has('dualDuct') || has('fcu') || has('zone')) return 'zone';
    return 'other';
  }

  /**
   * Tree from NF model records (Haystack equip rows). Parents come from the ref tags, never from names.
   * @param {Array<{ name?: string, pointType?: string, attrs?: any }>} records @returns {Tree}
   */
  function treeFromRecords(records) {
    /** @type {TreeInput[]} */
    const items = [];
    for (const r of records || []) {
      const a = (r && r.attrs) || {};
      const markers = String(a.markers || '').split(/[\s,]+/).filter(Boolean);
      const isEquip = r.pointType === 'EQUIPMENT' || markers.includes('equip');
      if (!isEquip || markers.includes('retired')) continue;
      const id = a.id || r.name;
      if (!id) continue;
      const kind = kindOfMarkers(markers);
      // Air handlers and plants are systems: a plant ref on an air handler says which plant serves it, not a parent.
      const parent = kind === 'ahu' || kind.endsWith('plant') ? null : kind === 'zone' ? (a.airRef || a.isFedBy || null) : parentRefOf(a);
      items.push({ id, kind, parent, label: a.dis || r.name || id });
    }
    return buildTree(items);
  }

  /** @param {Scope} scope @param {string} id @param {string} cls */
  function selfFlag(scope, id, cls) {
    const it = scope && scope.items ? scope.items[id] : undefined;
    return Boolean(it && /** @type {any} */ (it)[checkClass(cls)] === true);
  }

  /**
   * In scope for a class: the item and every ancestor are enabled. Items not in the tree are out of scope.
   * @param {Scope} scope @param {Tree} tree @param {string} id @param {string} cls
   */
  function isEnabled(scope, tree, id, cls) {
    let n = tree.nodes.get(id);
    if (!n) return false;
    while (n) {
      if (!selfFlag(scope, n.id, cls)) return false;
      n = n.parent ? tree.nodes.get(n.parent) : undefined;
    }
    return true;
  }

  /** Reason an item is out of scope, or null when in scope. @param {Scope} scope @param {Tree} tree @param {string} id @param {string} cls */
  function whyNot(scope, tree, id, cls) {
    const n = tree.nodes.get(id);
    if (!n) return 'not_in_model';
    if (!selfFlag(scope, id, cls)) return 'not_enabled';
    let p = n.parent ? tree.nodes.get(n.parent) : undefined;
    while (p) {
      if (!selfFlag(scope, p.id, cls)) return `parent_not_enabled:${p.id}`;
      p = p.parent ? tree.nodes.get(p.parent) : undefined;
    }
    return null;
  }

  /** @param {Tree} tree @param {string} id @returns {string[]} */
  function descendants(tree, id) {
    const out = [];
    const stack = [...((tree.nodes.get(id) || { children: [] }).children)];
    while (stack.length) {
      const c = /** @type {string} */ (stack.pop());
      out.push(c);
      stack.push(...((tree.nodes.get(c) || { children: [] }).children));
    }
    return out;
  }

  /**
   * New scope with flags changed. `cascade` applies the change to every descendant too.
   * @param {Scope} scope @param {Array<{ id: string, cls: string, on: boolean, cascade?: boolean }>} changes
   * @param {Tree} [tree] @param {string} [nowIso]
   * @returns {Scope}
   */
  function setFlags(scope, changes, tree, nowIso) {
    const next = normalize(scope);
    for (const ch of changes || []) {
      const cls = checkClass(ch.cls);
      if (!ID.test(String(ch.id))) throw new Error(`bad equipment id: ${String(ch.id)}`);
      const ids = [ch.id, ...(ch.cascade && tree ? descendants(tree, ch.id) : [])];
      for (const id of ids) {
        const it = next.items[id] || { optimization: false, functional_test: false };
        it[cls] = ch.on === true;
        next.items[id] = it;
      }
    }
    if (Object.keys(next.items).length > MAX_ITEMS) throw new Error('too many scope items');
    next.updated_at = nowIso || null;
    return normalize(next);
  }

  /**
   * New scope with an item's tuning overrides replaced (null clears them).
   * @param {Scope} scope @param {string} id @param {Record<string, number>|null} tuning @param {string} [nowIso]
   */
  function setTuning(scope, id, tuning, nowIso) {
    if (!ID.test(String(id))) throw new Error(`bad equipment id: ${String(id)}`);
    const next = normalize(scope);
    const it = next.items[id] || { optimization: false, functional_test: false };
    const clean = cleanTuning(tuning);
    if (clean) it.tuning = clean; else delete it.tuning;
    next.items[id] = it;
    next.updated_at = nowIso || null;
    return normalize(next);
  }

  /** In-scope zone ids under one parent, parent gating included. @param {Scope} scope @param {Tree} tree @param {string} parentId @param {string} cls */
  function enabledChildren(scope, tree, parentId, cls) {
    const n = tree.nodes.get(parentId);
    if (!n) return [];
    return n.children.filter((c) => isEnabled(scope, tree, c, cls));
  }

  /**
   * Filter an id list to the in-scope ones. Returns kept ids and, for the rest, why they were left out.
   * @param {Scope} scope @param {Tree} tree @param {string[]} ids @param {string} cls
   */
  function filterIds(scope, tree, ids, cls) {
    const kept = [];
    const excluded = [];
    for (const id of ids || []) {
      const why = whyNot(scope, tree, id, cls);
      if (why) excluded.push({ id, reason: why }); else kept.push(id);
    }
    return { kept, excluded };
  }

  /**
   * The page keys scope by data-model equipment id (`nfft-sim-rtu-1`), site configs by their own snake-case id
   * (`rtu_1`). A config item's optional `ref` names its data-model id: then only the flags stored under `ref` apply to
   * it, so what the page shows is what the hooks act on (a flag left under the config id is ignored). Pure.
   * @param {Scope} scope @param {Array<{ id: string, ref?: string }>} eq @returns {Scope}
   */
  function withRefs(scope, eq) {
    const items = { ...((scope && scope.items) || {}) };
    for (const e of eq || []) {
      if (!e || typeof e.ref !== 'string' || e.ref === e.id) continue;
      if (items[e.ref]) items[e.id] = items[e.ref];
      else delete items[e.id];
    }
    return { version: 1, updated_at: (scope && scope.updated_at) || null, items };
  }

  /**
   * A site config reduced to the in-scope equipment for a class. An air handler keeps only the boxes it serves that
   * are in scope. Returns the reduced config (or null when nothing is in scope) and what was left out.
   * @param {any} config @param {Scope} scope @param {string} cls
   */
  function applyToConfig(config, scope, cls) {
    checkClass(cls);
    const tree = treeFromConfig(config);
    const eq = Array.isArray(config && config.equipment) ? config.equipment : [];
    const { kept, excluded } = filterIds(withRefs(scope, eq), tree, eq.map((/** @type {any} */ e) => e.id), cls);
    const keep = new Set(kept);
    const equipment = eq.filter((/** @type {any} */ e) => keep.has(e.id)).map((/** @type {any} */ e) => (
      Array.isArray(e.serves) ? { ...e, serves: e.serves.filter((/** @type {string} */ s) => keep.has(s) || !tree.nodes.has(s)) } : e));
    return { config: equipment.length ? { ...config, equipment } : null, kept, excluded };
  }

  /** @param {Scope} scope @param {string} id */
  function tuningOf(scope, id) {
    const it = scope && scope.items ? scope.items[id] : undefined;
    return it && it.tuning ? { ...it.tuning } : {};
  }

  /**
   * Merge an item's tuning overrides into an app's defaults. Only numeric keys the defaults define are applied, and
   * only inside optional [min, max] bounds. Everything else is reported, not applied.
   * @param {Record<string, number>} defaults @param {Scope} scope @param {string} id
   * @param {Record<string, [number, number]>} [bounds]
   */
  function resolveTuning(defaults, scope, id, bounds) {
    const values = { ...defaults };
    const applied = [];
    const rejected = [];
    for (const [k, v] of Object.entries(tuningOf(scope, id))) {
      const b = bounds && bounds[k];
      if (!(k in defaults) || typeof defaults[k] !== 'number') rejected.push({ key: k, reason: 'unknown_key' });
      else if (b && (v < b[0] || v > b[1])) rejected.push({ key: k, reason: 'out_of_bounds' });
      else { values[k] = v; applied.push(k); }
    }
    return { values, applied, rejected };
  }

  /** Counts for indicators. @param {Scope} scope @param {Tree} tree */
  function summary(scope, tree) {
    /** @type {Record<string, { total: number, optimization: number, functional_test: number }>} */
    const byKind = {};
    let total = 0;
    const counts = { optimization: 0, functional_test: 0 };
    for (const n of tree.nodes.values()) {
      total += 1;
      const k = (byKind[n.kind] = byKind[n.kind] || { total: 0, optimization: 0, functional_test: 0 });
      k.total += 1;
      for (const c of CLASSES) {
        if (isEnabled(scope, tree, n.id, c)) { /** @type {any} */ (counts)[c] += 1; /** @type {any} */ (k)[c] += 1; }
      }
    }
    return { total, ...counts, byKind };
  }

  return {
    CLASSES, MAX_ITEMS, emptyScope, normalize, buildTree, treeFromConfig, treeFromRecords, kindOfMarkers, parentRefOf,
    selfFlag, isEnabled, whyNot, descendants, setFlags, setTuning, enabledChildren, filterIds, applyToConfig, withRefs, tuningOf,
    resolveTuning, summary,
  };
});
