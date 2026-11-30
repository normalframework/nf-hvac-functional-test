# Equipment scope

Every item in the NF data model (plant, chiller, boiler, cooling tower, pump, heat pump, air handler, VAV box, radiant
or other zone) has
two enable flags: `optimization` and `functional_test`. Both are OFF by default. Hooks act only on items that are
enabled for their class; everything else stays on its existing local control.

## Rules

- Parent gating. An item is in scope only when its own flag and the flag of every ancestor are on. A VAV box under an
  air handler that is not enabled is out of scope for air-handler sequences even if the box is ticked.
- Trim and respond counts requests only from in-scope zones. Out-of-scope zones still exist physically; their requests
  are ignored.
- Functional tests keep only in-scope equipment from the site config (an air handler keeps only the in-scope boxes it
  serves). A start with nothing in scope is refused with `scope_empty` before anything is queued.
- The tree comes from Haystack refs (`airRef`, `isFedBy`, `chilledWaterPlantRef`, `hotWaterPlantRef`,
  `condenserWaterPlantRef`, `plantRef`) or, for functional tests, from `serves` in the site config. Never from names.
- A missing or damaged scope file reads as everything OFF.
- Ids: the page keys scope by data-model equipment id. A site config item names its data-model id in `ref` (the
  simulator's config does: `rtu_1` has `ref: nfft-sim-rtu-1`); then only the flags under `ref` apply to that item. An
  item without `ref` uses its config id.

## Storage

Per site, in the app state folder on the station: `scope.json`, written atomically by `hooks/lib/core/scope_store.js`.
The page reads and changes it through the admin hook action `scope` (`op: get | set | tuning`). Changing scope writes
no point. In demo mode the page keeps scope in the browser only.

```json
{
  "version": 1,
  "items": {
    "ahu-1": { "optimization": true, "functional_test": false, "tuning": { "SPmax": 300 } },
    "vav-1-01": { "optimization": true, "functional_test": false }
  },
  "updated_at": "2026-11-30T17:00:00.000Z"
}
```

## Per-item tuning

`tuning` holds numeric overrides of an app's defaults for one item. The per-site adapter applies them with
`resolveTuning(defaults, scope, id, bounds)`: only keys the app's defaults define are applied, only inside the app's
bounds, and everything else is reported back as rejected. Tuning never enables an item.

## Page

The Scope tab shows a checkbox tree (system, then equipment, then zone) with the effective state of each item
(`in scope`, `parent off`, `off`) and bulk on/off per system and class. The header pill shows how many items each
class may act on; the trim and respond panel shows its air handler's state and how many zones send requests.

## Code

| File | Contents |
|---|---|
| `hooks/lib/core/scope.js` | Pure scope logic (browser copy `static/scope-core.js`). |
| `hooks/lib/core/scope_store.js` | Per-site file storage. |
| `hooks/lib/apps/functional-test/admin.js`, `runtime.js` | `scope` action, start gate, config filter. |
| `hooks/lib/apps/airside-g36/binding.js`, `tr_scenario.js` | Scope on the airside binding and the T&R requests. |
| `static/scope-view.js` | Scope tab, controller and header indicator. |
| `tests/scope.test.mjs` | Default off, gating, storage, tuning, configs, and T&R with 0, 1, 2 and all zones. |
