# nf-hvac-functional-test

Normal Framework (NF) HVAC hooks in one repository: functional tests and supervisory optimization sequences for air
handlers, VAV boxes and central plants. Everything is driven by the data model (NF Haystack tags mapped to Open-FDD
roles), runs in simulation first, and labels every plotted value with where it came from.

> Status: the functional test app is implemented (dry-run by default); Guideline 36 trim and respond and the chiller
> plant run on the simulator; every other system type LBNL covers in CDL has a placeholder app
> ([docs/CDL_COVERAGE.md](docs/CDL_COVERAGE.md)). Install: [docs/INSTALL.md](docs/INSTALL.md). Planned work:
> [docs/ROADMAP.md](docs/ROADMAP.md).

![Animated chiller plant dashboards over one simulated cooling season: chiller part load, tower approach and plant power](docs/screenshots/chiller_plant_season_simulator.gif)

*Simulator: demo building 2, chiller plant teaching model with illustrative EnergyPlus-form curves. Not a real site.
Still image: [light](docs/screenshots/chiller_plant_dashboards_light.png) ·
[dark](docs/screenshots/chiller_plant_dashboards_dark.png). More views: [docs/SCREENSHOTS.md](docs/SCREENSHOTS.md).*

## Quick start (core only)

No NF station, simulator service or BOPTEST is needed to try the page or run the tests.

```bash
npm ci
npm test                 # node:test suites, no network
npx --yes http-server static -p 8080   # or any static file server
# open http://localhost:8080/index.html?demo=1
```

On a station the functional test runs as a dry run by default; a live write also needs `confirm_live`
([docs/INSTALL.md](docs/INSTALL.md), [docs/OPERATIONS.md](docs/OPERATIONS.md)). The optional simulators are described
in [docs/SIMULATOR.md](docs/SIMULATOR.md).

## Guides

| Topic | Start here | Status |
|---|---|---|
| Functional testing (AHU, VAV max cooling, hot-water waterside) | [apps/functional-test](apps/functional-test/), [docs/DESIGN.md](docs/DESIGN.md), [docs/OPERATIONS.md](docs/OPERATIONS.md) | Implemented, dry-run default |
| AHU, VAV and Guideline 36 | [apps/airside-g36](apps/airside-g36/), [docs/AIRSIDE-RESETS.md](docs/AIRSIDE-RESETS.md), [docs/CDL_COVERAGE.md](docs/CDL_COVERAGE.md) | Reference implementation on the simulator |
| Hydronics and central plants | [apps/chiller-plant](apps/chiller-plant/), [apps/boiler-plant](apps/boiler-plant/), [docs/OPERATING_POINT.md](docs/OPERATING_POINT.md) | Chiller plant on the simulator; others placeholders |
| Psychrometrics and recovery wheels | [docs/HVAC-ALGORITHMS.md](docs/HVAC-ALGORITHMS.md), [psychrometric explainer](docs/screenshots/airside_psychrometric_explainer.png) | Mixing/coil explainer implemented; wheel lesson planned ([#73](https://github.com/normalframework/nf-hvac-functional-test/issues/73)) |
| Optional simulation and digital twins | [docs/SIMULATOR.md](docs/SIMULATOR.md), [docs/SIM_BACKENDS.md](docs/SIM_BACKENDS.md), [docs/COSIM_CONTRACT.md](docs/COSIM_CONTRACT.md) | Optional; core runs without it |
| All apps and safety classes | [apps/README.md](apps/README.md), [docs/SAFETY_CLASSES.md](docs/SAFETY_CLASSES.md), [docs/SCOPE.md](docs/SCOPE.md) | |
| Developers and coding agents | [Development](#development), [AGENTS.md](AGENTS.md), [docs/DECISIONS.md](docs/DECISIONS.md) | |
| Roadmap | [docs/ROADMAP.md](docs/ROADMAP.md) | Planned work, tracked as issues |

## Repository map

| Path | What it is |
|---|---|
| [apps/functional-test](apps/functional-test/) | AHU, VAV max-cooling and hot-water waterside functional tests: override, capture, always release. |
| [apps/airside-g36](apps/airside-g36/) | Guideline 36 trim and respond: reference blocks and a simulator panel, cross-check for CDL-generated hooks. |
| [apps/chiller-plant](apps/chiller-plant/) | Chiller plant dashboards (Hartman bands, part load, tower approach, low delta-T, plant reset, staging). |
| [apps/boiler-plant](apps/boiler-plant/), [apps/optimal-start](apps/optimal-start/) | Placeholders. |
| `hooks/` | The four NF hook entry points; `hooks/lib/core/` shared core (NF client, roles, units, writers and release, scope), `hooks/lib/apps/<app>/` app logic, `hooks/lib/sim/` simulator and co-sim adapter. |
| `static/` | The operator page (ECharts, strict CSP). Browser copies of shared hook files are generated. |
| `sim-device/` | BACnet/IP sim device, EnergyPlus co-sim client and bindings (`cosim-http/1.0`). |
| `schema/`, `vendor/roles/` | Site config schema, co-sim binding schema, pinned Open-FDD roles. |
| `tests/` | `node:test` suites, no network. |

boiler-plant, chiller-plant and optimal-start were formerly separate repositories, now `apps/...` here. Details:
[apps/README.md](apps/README.md).

## Two demo buildings

Open the page with no station: serve `static/` and open `index.html?demo=1`.

| Demo | URL | Building |
|---|---|---|
| 1. Office, 36 VAV | `?demo=1` | One rooftop unit, 36 VAV boxes with hot-water reheat on two floors, one hot-water plant (`static/demo-acme.json`). |
| 2. Large office, chiller plant | `?demo=1&building=chiller-plant` | Six air handlers, three chillers, three tower cells, chilled and condenser water pumps (`static/demo-chiller-plant.json`). |

Both are SAMPLE layouts turned into NF model records at load time, so the page reads them exactly as it reads a site.
Nothing in the code names a site, a point or a count.

## Data model first

- **Selection by tags and refs.** Equipment, points and roles come from NF Haystack tags mapped to Open-FDD roles
  (`vendor/roles/openfdd-roles.json`), and from refs (`airRef`, `chilledWaterPlantRef`, `chillerRef`). Equipment
  without the ref is never adopted; missing roles are listed as gaps, not filled in.
- **Per-equipment scope.** Every item has `optimization` and `functional_test` flags, default OFF, stored per site.
  Hooks act only on enabled items whose parent is enabled; everything else stays on local control
  ([docs/SCOPE.md](docs/SCOPE.md)).
- **Source quality on every value.** `measured`, `derived`, `eplus_live`, `eplus_fill`, `sim`, `design`,
  `illustrative` or `missing`, shown next to each chart.
- **SI inside.** Hooks and checks compute in SI; the page's units switch changes display only.

## Simulation first, private field hooks

1. **Simulate.** Each hook runs against the JS teaching plant (fast, in CI) and the EnergyPlus co-simulation
   (`cosim-http/1.0`, physics). The binding from plugin roles to co-sim roles is a configuration file
   (`sim-device/bindings/`), so a new model or service is a new file. For an EnergyPlus run the page offers
   **Download IDF** with the EnergyPlus version and SHA-256 of the model.
2. **Generate.** Guideline 36 sequences come from the LBNL CDL, compiled to NF JavaScript. The layers stay separate:
   generated sequence logic, the Haystack-role binding, and a per-site adapter (EnergyPlus in simulation, BACnet in
   the field).
3. **Field.** Moving a hook to real equipment is a separate, attended step: a person and a coding agent review the
   bindings, clamps and timings on the site, run the launch checks and keep the tuned hook in their own private
   repository. Field-tuned values are not merged back here as defaults.

## Screenshots

The landing page keeps one hero animation. Trim and respond, chiller plant, equipment scope, airside, waterside and
psychrometric views are in [docs/SCREENSHOTS.md](docs/SCREENSHOTS.md).

## Built on

- [normalframework/obc](https://github.com/normalframework/obc), Stephen Dawson-Haggerty's OpenBuildingControls
  compiler from CDL to NF JavaScript, is used under the hood for CDL-generated Guideline 36 hooks.
- [normalframework/gl36-demo](https://github.com/normalframework/gl36-demo) is the reference for running Guideline 36
  on NF.
- Ben's earlier Java trim and respond blocks (written for another BAS platform) were derived from the gl36-demo
  JavaScript, so the reference trim and respond here is a cross-check of the same lineage, not an independent design.
- [LBNL OpenBuildingControls](https://obc.lbl.gov) and the Guideline 36 package of the
  [Modelica Buildings Library](https://simulationresearch.lbl.gov/modelica/) (`Buildings.Controls.OBC.ASHRAE.G36`).
- [EnergyPlus](https://energyplus.net) for the co-simulation, [Open-FDD](https://github.com/bbartling/open-fdd) for
  roles, units and theme, [Apache ECharts](https://echarts.apache.org) for charts.

## Development

Requires Node.js 20 or newer (CI runs 20 and 22). Tests use `node:test` (`tests/*.test.mjs`) and do not open network connections. The layout follows the Open-FDD NF app: `hooks/*.js` with `hooks/lib/` grouped into `core/` (shared NF, data model and safety core), `apps/<app>/` (each app's hook logic) and `sim/` (repository map: [apps/README.md](apps/README.md)) (see [docs/HVAC-ALGORITHMS.md](docs/HVAC-ALGORITHMS.md)), a flat `static/` page with `static/vendor/` (ECharts 5.5.1, Oxigraph 0.5.13, Open-FDD's `units.js`, `theme.js`, `model.js` and `paging.js`), `tests/` with `tests/fixtures/`, and `types/`.

```bash
npm ci
npm test
npm run lint
npm run typecheck
npm run coverage
npm run validate:examples
npm run scan
npm run build:demo     # regenerate static/demo-data.js after plan changes
npm run build:roles    # regenerate static/roles-223p.js from vendor/roles/openfdd-roles.json
```

To view the page without a station, serve `static/` with any static file server and open `index.html?demo=1`.

The simulator plant has two engines: the default JS teaching plant (labelled "not EnergyPlus") and a live 1-minute EnergyPlus co-simulation (`sim-device/eplus/`, engine setting in [docs/SIMULATOR.md](docs/SIMULATOR.md)). The page names the engine that is running. Coding agents start with [AGENTS.md](AGENTS.md).

`dry_run` defaults to true. A live write also needs `confirm_live` on the start request. BACnet priority defaults to 8 and must be an integer from 3 to 16. Priorities 1 and 2 are rejected.

Site policy is validated against `schema/site-config.schema.json`. See `examples/site-config.example.json`. Haystack role tag mappings are projected from `vendor/roles/openfdd-roles.json` (`schema/haystack-role-map.json` is that projection). The Open-FDD pin is `schema/openfdd-roles.pin.json`: version `1.1.0-draft.1`, release tag `v5.0.22` (commit `634b2dc648f1fecfb53aeff19567e8eb0a146a76`), sha256 `c36ff0ed62b4c31401f509ff7fd7dc1fc626ec783ea3717d694ea37fdc89b7cc`. `npm run roles:sync` fetches the file at the tag and at that commit and fails unless both are byte-identical to the vendored copy with the same version, release and role names. The shared Turtle role-file pin is `schema/shared-role-file.pin.json`; it stays `not_vendored` (RDF stays in Open-FDD, see D19 and D29). `tests/shared-model.test.mjs` and `tests/model-source.test.mjs` prove the hooks and the graphic bind the same NF points to the same Open-FDD roles. Offline validation of RDF models is a CI step (`rdflib==7.6.0`, `ontoenv==0.6.4`, `pyshifty==0.6.0`) and is not part of the NF hook.

## Documents

- [docs/ROADMAP.md](docs/ROADMAP.md): planned work, grouped and linked to issues.
- [docs/SCREENSHOTS.md](docs/SCREENSHOTS.md): screenshots and animations from the demo buildings.
- [apps/README.md](apps/README.md): the apps, where their code lives, safety classes.
- [docs/SCOPE.md](docs/SCOPE.md): per-equipment optimization and functional-test scope.
- [docs/CDL_COVERAGE.md](docs/CDL_COVERAGE.md): LBNL CDL sequences per system type and what normalframework/obc translates.
- [docs/COSIM_CONTRACT.md](docs/COSIM_CONTRACT.md): co-sim contract, bindings and the Download IDF route.
- [AGENTS.md](AGENTS.md): context and rules for coding agents, including the EnergyPlus co-simulation.
- [docs/SIMULATOR.md](docs/SIMULATOR.md): bench simulator, BACnet sim device, EnergyPlus co-simulation.
- [sim-device/eplus/README.md](sim-device/eplus/README.md) and [examples/energyplus-cosim.md](examples/energyplus-cosim.md): build, serve and call an EnergyPlus model.
- [docs/HVAC-ALGORITHMS.md](docs/HVAC-ALGORITHMS.md): which files are the HVAC test algorithms (AHU, VAV, waterside) and which are NF glue, simulator or UI.
- [docs/DESIGN.md](docs/DESIGN.md): sequence, state machine, config schema, data logging, safety, NF integration, test plan.
- [docs/INSTALL.md](docs/INSTALL.md): install from git, options, and the recommended write guardrail.
- [docs/OPERATIONS.md](docs/OPERATIONS.md): dry-run rehearsal, lab checklist, and `NEEDS_ATTENTION`.
- [docs/sql-examples.md](docs/sql-examples.md): label trends with manifest step windows.
- [docs/DECISIONS.md](docs/DECISIONS.md): departures from the design.

## License

Apache-2.0. See [LICENSE](LICENSE).
