# Functional test

Short, attended AHU, VAV and hot-water tests: override equipment into defined states, capture data tagged with run and
step ids, release every override. Safety class: functional test (`docs/SAFETY_CLASSES.md`).

| Path | Contents |
|---|---|
| `hooks/lib/apps/functional-test/runtime.js`, `admin.js` | Engine tick and admin hook logic |
| `hooks/lib/apps/functional-test/trigger_run.js`, `trigger_store.js` | Scheduled monthly trigger |
| `hooks/lib/apps/functional-test/signoff.js`, `status_page.js` | Simulation sign-off gate, status page |
| `hooks/lib/apps/functional-test/airside/` | AHU plan (`ahu.recirc`, `ahu.oa100`) |
| `hooks/lib/apps/functional-test/vav/` | VAV max-cooling strategies |
| `hooks/lib/apps/functional-test/waterside/` | Hot-water plant plan |

The design is `docs/DESIGN.md`; algorithms are listed in `docs/HVAC-ALGORITHMS.md`.
