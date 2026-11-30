# Apps

This repository is the one place for Normal Framework (NF) HVAC hooks: functional tests and supervisory optimization
sequences. Every app binds to equipment through the NF data model (Haystack tags on points, mapped to Open-FDD roles
from `vendor/roles/openfdd-roles.json`), never through site, equipment or point names. Every app runs in simulation
first: the JS teaching plant and the EnergyPlus co-simulation (`docs/COSIM_CONTRACT.md`).

| App | Folder | Safety class | Status |
|---|---|---|---|
| Functional test (AHU, VAV max cooling, hot-water waterside) | [functional-test](functional-test/) | Functional test | Implemented |
| Airside Guideline 36 trim and respond | [airside-g36](airside-g36/) | Optimization (reference, simulator only) | Reference implementation |
| Chiller plant dashboards and plant reset sequences | [chiller-plant](chiller-plant/) | Read only; optimization in simulation | Dashboards and simulated sequences |
| G36 multiple-zone VAV air handler | [g36-multizone-ahu](g36-multizone-ahu/) | Optimization | Placeholder |
| G36 single-zone VAV air handler | [g36-singlezone-ahu](g36-singlezone-ahu/) | Optimization | Placeholder |
| G36 VAV terminal units | [g36-vav-terminal-units](g36-vav-terminal-units/) | Optimization | Placeholder |
| G36 dual-duct terminal units | [g36-dual-duct-terminal-units](g36-dual-duct-terminal-units/) | Optimization | Placeholder |
| G36 fan coil units | [g36-fan-coil-units](g36-fan-coil-units/) | Optimization | Placeholder |
| G36 zone groups | [g36-zone-groups](g36-zone-groups/) | Optimization | Placeholder |
| Optimal start | [optimal-start](optimal-start/) | Optimization | Placeholder |
| Generic trim and respond | [trim-and-respond](trim-and-respond/) | Optimization | Placeholder |
| Cooling towers | [cooling-towers](cooling-towers/) | Optimization | Placeholder |
| Boiler plant | [boiler-plant](boiler-plant/) | Optimization | Placeholder |
| Air-to-water heat pump plant | [heat-pump-plant](heat-pump-plant/) | Optimization | Placeholder |
| Heat recovery chillers | [heat-recovery-chillers](heat-recovery-chillers/) | Optimization | Placeholder |
| Ground loop and geothermal | [ground-loop](ground-loop/) | Optimization | Placeholder |
| Radiant systems | [radiant-systems](radiant-systems/) | Optimization | Placeholder |

Every folder has a row in [catalog.json](catalog.json): LBNL CDL classes, normalframework/obc translation result, scope
kinds (default OFF), Open-FDD roles and EnergyPlus bundle. Summary and credits:
[docs/CDL_COVERAGE.md](../docs/CDL_COVERAGE.md).

## Where the code lives

NF runs hooks from `hooks/` and serves the page from `static/` of one app root, so app code cannot live only under
`apps/`. Each `apps/<name>/README.md` names its files.

| Path | Contents |
|---|---|
| `hooks/*.js` | The four registered hook entry points (`admin`, `sim`, `tick`, `trigger`). |
| `hooks/lib/core/` | Shared core: NF client, roles and data model binding, units, config gates and BACnet priority, override ledger, writers and release, sequence runner and interlocks, evidence and source quality. No app logic. |
| `hooks/lib/apps/<name>/` | Hook-side logic of one app. |
| `hooks/lib/sim/` | Simulator layouts, JS teaching plant, co-sim adapter. Shared by all apps. |
| `static/` | The operator page. Browser copies of shared hook files are generated (`npm run sync:browser`). |
| `sim-device/` | BACnet/IP sim device and the EnergyPlus co-sim server and bindings. |
| `tests/` | `node:test` suites; no network. |

## Safety classes

See [docs/SAFETY_CLASSES.md](../docs/SAFETY_CLASSES.md). In short: functional tests are short, attended overrides that
always release; optimization sequences are continuous supervisory writes at a lower BACnet priority with a stale-data
watchdog, clamps and a supervisory lock that a functional test pre-empts.

## Equipment scope

Every item in the data model has `optimization` and `functional_test` enable flags, default OFF and stored per site.
Hooks act only on enabled items, with parent gating; out-of-scope equipment stays on its local control. See
[docs/SCOPE.md](../docs/SCOPE.md).

## Simulation first, private field hooks

The repository's goal is that every hook works against the simulator: the JS teaching plant for fast tests and the
EnergyPlus co-simulation for physics. Moving a hook to real equipment is a separate, attended step: a person and a
coding agent review the bindings, clamps and timings on the site, run the launch checks and keep the tuned hook in
their own private repository. Field-tuned parameters are not merged back here as defaults.
