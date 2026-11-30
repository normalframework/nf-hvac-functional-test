# nf-hvac-functional-test

A Normal Framework (NF) app that runs automated HVAC functional tests on air handling units (AHUs), with an optional VAV max-cooling-airflow step. It overrides equipment into defined test states, captures higher-rate data tagged with run and step IDs, and always releases every override it wrote.

> Status: v0.1 is implemented. Dry-run is the default. See [docs/INSTALL.md](docs/INSTALL.md) and [docs/OPERATIONS.md](docs/OPERATIONS.md).

## What it does

1. **AHU functional test.** Puts one AHU through a fixed sequence: baseline, full recirculation (OA damper and both coil valves closed), and optionally 100% outside air when economizer conditions are suitable. Holds each step for an adjustable time. A separate **waterside functional test** on the hot-water plant runs only after a completed airside run, as in test and balance: pump and DP verification, every reheat valve stroked to full flow, and boiler enable (see `docs/SIMULATOR.md`).
2. **Optional VAV max-cooling-airflow step.** Keeps the AHU in a test state and drives VAV boxes to maximum cooling airflow for an adjustable time (default 30 min), using one of three strategies: toggle a single BAS point, write a per-box flush-mode point, or write each box's airflow setpoint to its cooling maximum. Boxes that cannot be driven are skipped and reported.
3. **Data capture.** Samples the involved points at a higher rate during the test window into a dedicated NF layer, and writes a run manifest with step timestamps so SQL tools can label the data. Analysis is out of scope.
4. **Safety.** Dry-run by default, writes at a configurable BACnet priority (default 8), NF command contexts with a short lease and keepalive, a persisted override ledger, interlocks, and release on end, abort, timeout and restart.

5. **Scheduled trigger.** An NF scheduled hook checks a stored monthly recurrence (first..fourth or last weekday of the month, optionally only in chosen months, at a site-local time) and skips occurrences in occupied hours or on holidays from an NF schedule (read only). It is off by default. Dry-run mode rehearses on schedule with no writes. Live runs need an explicit arm step in the page. The weekly test-window grid widget (`static/week-grid.js`) is kept in the repo but no longer on the page.
6. **Operator page.** Tabs:
   - **Simulator** (landing): one live BAS-style schematic of the building drawn entirely from the NF model (air handlers, floors, VAV boxes and plants are whatever the model holds): animated airflow and hot water, live values, zone colours, and the running test step highlighted on the equipment it touches. A source switch shows the simulator's equipment or the live site's, next to the app's test target and the sign-off gate.
   - **Airside** (test 1 of 2): an animated schematic per air handler drawn from the model (OA and return dampers whose blades stroke to their position, filter, coils, a fan that spins with its speed, supply and return ducts, every VAV box with its damper and airflow bar) with particles moving at the measured airflow, coloured by air temperature; live checks for `ahu.recirc` and `vav.max_cool`; a **psychrometric chart and performance curves** panel (below); the supply fan curve with its live operating point; and the airside state machine. The 223P model check sits underneath, collapsed.
   - **Waterside** (test 2 of 2, after the airside test): the hot-water plant the same way (boiler with its flame, pump impeller, supply and return mains, risers and floor headers, every reheat valve and coil with its stem stroking, bypass and DP sensor), particles at the measured water flow, live checks for `hw.pump_dp`, `hw.reheat_max` and `hw.boiler_enable`, the pump curve with its live operating point, and the waterside state machine. See `docs/OPERATING_POINT.md` and `docs/SIMULATOR.md`.
   - **State machine**: an Airside | Waterside switch; each sequence (`ahu.recirc`, `vav.max_cool`, `hw.*`) as a state diagram with the live state highlighted, what the step writes and the evidence checks, a read-only viewer of the deployed hook source behind each state, and the run details (countdowns, step timeline, active NF commands).
   - **Schedule** and **Run history**.

   Open it with `?demo=1` to run it on fixture data with no station: the Simulator, Airside and Waterside windows then show the ACME building sim (1 air handler, 36 VAV boxes on 2 floors, 1 hot-water plant) from `static/demo-acme.json`. Add `&frame=N` to hold one frame.

   **Many boxes stay readable.** With more than 8 boxes on an air handler or plant, each floor draws its zone groups (the `zoneGroup` attribute on each box, or "Boxes 1–6" chunks when the model has none) as one node with a box count, roll-up airflow (or valve position), how many boxes are cold/warm or under test, and a chip per box. Click a group to open its boxes, a floor name to open the whole floor, and a box for its detail card (zone temperature and setpoint, airflow against setpoint, damper, reheat, discharge air, max-cool strategy). On a phone the test-window schematics keep a readable size and scroll sideways.

   ![ACME, 36 VAV boxes, airside (light)](docs/screenshots/acme_36_vav_airside_light.gif)

   ![ACME, 36 VAV boxes, airside (dark)](docs/screenshots/acme_36_vav_airside_dark.gif)

   Waterside: [light](docs/screenshots/acme_36_vav_waterside_light.gif) · [dark](docs/screenshots/acme_36_vav_waterside_dark.gif). Captured from the page in `?demo=1` mode (simulated values, no station).

   **Psychrometric chart and airside performance curves** (Airside tab, read only). The chart plots the AHU loop, outdoor (O), mixed (M), off coil (C), supply (S) and room/return (R), on dry bulb against humidity ratio with the saturation curve, RH and enthalpy lines and a process-direction compass, and lists coil, condensate, room and SHR loads with their formulas. Properties come from PsychroLib 2.5.0 (ASHRAE Fundamentals chapter 1, vendored unmodified in `static/vendor/psychrolib/`); pressure comes from the site's `geoElevation` tag, or sea level, stated on the chart. Every point, axis value and load carries its source: measured NF point, derived (with the formula), EnergyPlus live, EnergyPlus gap fill, simulator, design, or missing. A state without a humidity is drawn as a dotted dry-bulb marker and the loop stays open; nothing is guessed.

   Screenshots below are from the JS teaching plant in `?demo=1`, not a live EnergyPlus run. On that plant the live loop is open: the model has no outdoor, mixed or supply humidity, and return humidity is a fixed catalog value.

   ![Psychrometric chart, live from the model (JS teaching plant)](docs/screenshots/airside_psychrometric_teaching_plant.png)

   An **Illustrative explainer** plays a worked humid-coastal loop (40 °C / 50 % outside, 24 °C / 50 % room, 5 m³/s, 20 % outdoor air), labelled not live. The same view in dark theme with IP units is [here](docs/screenshots/airside_psychrometric_explainer_dark_ip.png).

   ![Psychrometric chart, illustrative explainer (not live)](docs/screenshots/airside_psychrometric_explainer.png)

   The **Performance curves** view draws fan airflow vs power, speed and duct static, coil entering/leaving air and sensible load vs airflow, OA fraction vs OA damper, and VAV airflow vs damper and vs design maximum, each only from signals the model has. A curve whose input is missing or synthetic in the simulator is shown as unsupported with the missing inputs named. Design curves are dashed and carry their source (the checked-in `design-values.json` is a SAMPLE file).

   ![Airside performance curves (JS teaching plant)](docs/screenshots/airside_curves_teaching_plant.png)

   **Units and theme follow Open-FDD 5.0.22.** The page loads Open-FDD's `units.js`, `theme.js`, `base.css`, `theme-init.js` and the ECharts 5.5.1 ESM build unmodified (pinned in `tests/openfdd-sync.test.mjs`). Values are stored and checked in SI; the header units button switches display only (°C · SI default, °F · IP), and the hooks convert BACnet units with the same Open-FDD table (`vendor/open-fdd/units.js`). The light/dark button is Open-FDD's.
7. **What can be tested, and a VAV max-cooling test.** Each VAV box gets an override strategy (writable airflow setpoint, boolean flush / max-flow, or enumerated box mode), or is reported with what is missing. The VAV max-cooling test commands every testable box to its cooling maximum, then flags deficiencies (starved box, damper open but low flow, duct static not maintained, fan at 100%). A prominent **Functional test ACTIVE** banner with per-system and site-wide Abort-and-release is shown while a run is in progress.
8. **Optional bench simulator.** A `sim` hook can create new local BACnet objects on a bench station so the graphic has fake AHU / VAV / reheat data to display. It is off by default and stays a no-op until `enableSimulator` is true and `simulatorConfirm` is the phrase `CREATE_LOCAL_SIM`. See [docs/SIMULATOR.md](docs/SIMULATOR.md).

### Model source and Open-FDD

NF's Haystack tags are the source of truth: the graphic's 223P model is derived from them on every build (tags → Open-FDD role per the roles file's binding rules → the 223P pattern of that role), never hand-edited or stored. When the Open-FDD app is installed on the same NF, the page reads Open-FDD's own graph through its read-only `rdf` hook instead of building a second one; when Open-FDD is absent, erroring or slow (5 s timeout, re-checked every 5 minutes while the tab is open) it builds the same Turtle from NF's point records with a vendored, unmodified copy of Open-FDD's `model.js`, so both paths give the same snapshot and the model is rebuilt only when tags change. One graph build is cached in the browser, no RDF validation runs at runtime (that stays in CI, as in Open-FDD), and nothing here writes to Open-FDD's data.

Each plugin works alone or together: neither needs the other, and installing, removing or upgrading Open-FDD needs no reconfiguration here.

Point roles use ASHRAE 223P-derived snake_case names (same convention as Open-FDD). The test plan is built from the equipment model. Haystack tags are the model path. The hooks still refuse Turtle input (D19); Oxigraph 0.5.13 is vendored for the page's graphic only, and nothing runs OntoEnv or Shifty or fetches ontologies at runtime. A point is writable only when the model marks it writable. No site, equipment or point names are hard-coded.


## VAV override strategies

Sites can mix boxes whose airflow setpoints are BACnet-writable with boxes that only expose a boolean flush / max-flow point, or a multistate / enumerated box-mode point. The plugin does not hard-code one write method.

Each VAV is assigned a small strategy module from the bound data model, or from an optional per-box `vav_override` object in the site config:

| Strategy id | What it writes | Typical when |
| --- | --- | --- |
| `write_airflow_setpoint` | The box's `discharge_air_volume_flow_rate_setpoint` to its cooling maximum, then release | The setpoint is writable |
| `toggle_boolean` | A boolean point (default `purge_operating_mode_command`) to a configured on/off value | The box has a flush or max-flow flag, not a writable airflow setpoint |
| `set_multistate` | An enumerated / numeric mode point to a configured value, then a release value | The box exposes a mode enum |
| `unsupported` | Nothing | No usable write path; the box is listed as not testable with the missing points |

Legacy plan names `airflow_setpoint`, `flush_point` and `bas_toggle` still resolve (`bas_toggle` is the older shared AHU-level write, not a per-box write). Auto-detect prefers a writable airflow setpoint, then a per-box boolean, then a mode enum. An explicit `vav_override` always wins. Abort and guaranteed release undo whatever that strategy commanded.

A vendor-neutral example (vendor A = writable setpoint, vendor B = boolean flush, a third box = enumerated mode) is in `docs/mixed-vendor-vav-overrides.json`.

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

The simulator plant has two engines: the default JS teaching plant (`NFFT_SIM_ENGINE=js`, labelled "not EnergyPlus") and a live 1-minute EnergyPlus co-simulation (`NFFT_SIM_ENGINE=cosim`, `sim-device/eplus/`). The page names the engine that is running. Coding agents start with [AGENTS.md](AGENTS.md).

`dry_run` defaults to true. A live write also needs `confirm_live` on the start request. BACnet priority defaults to 8 and must be an integer from 3 to 16. Priorities 1 and 2 are rejected.

Site policy is validated against `schema/site-config.schema.json`. See `examples/site-config.example.json`. Haystack role tag mappings are projected from `vendor/roles/openfdd-roles.json` (`schema/haystack-role-map.json` is that projection). The Open-FDD pin is `schema/openfdd-roles.pin.json`: version `1.1.0-draft.1`, release tag `v5.0.22` (commit `634b2dc648f1fecfb53aeff19567e8eb0a146a76`), sha256 `c36ff0ed62b4c31401f509ff7fd7dc1fc626ec783ea3717d694ea37fdc89b7cc`. `npm run roles:sync` fetches the file at the tag and at that commit and fails unless both are byte-identical to the vendored copy with the same version, release and role names. The shared Turtle role-file pin is `schema/shared-role-file.pin.json`; it stays `not_vendored` (RDF stays in Open-FDD, see D19 and D29). `tests/shared-model.test.mjs` and `tests/model-source.test.mjs` prove the hooks and the graphic bind the same NF points to the same Open-FDD roles. Offline validation of RDF models is a CI step (`rdflib==7.6.0`, `ontoenv==0.6.4`, `pyshifty==0.6.0`) and is not part of the NF hook. See `docs/superpowers/plans/2026-11-26-rdf-alignment.md`.

## Documents

- [AGENTS.md](AGENTS.md): context and rules for coding agents, including the EnergyPlus co-simulation.
- [docs/SIMULATOR.md](docs/SIMULATOR.md): bench simulator, BACnet sim device, EnergyPlus co-simulation.
- [sim-device/eplus/README.md](sim-device/eplus/README.md) and [examples/energyplus-cosim.md](examples/energyplus-cosim.md): build, serve and call an EnergyPlus model.
- [docs/HVAC-ALGORITHMS.md](docs/HVAC-ALGORITHMS.md): which files are the HVAC test algorithms (AHU, VAV, waterside) and which are NF glue, simulator or UI.
- [docs/DESIGN.md](docs/DESIGN.md): sequence, state machine, config schema, data logging, safety, NF integration, test plan.
- [docs/INSTALL.md](docs/INSTALL.md): install from git, options, and the recommended write guardrail.
- [docs/OPERATIONS.md](docs/OPERATIONS.md): dry-run rehearsal, lab checklist, and `NEEDS_ATTENTION`.
- [docs/sql-examples.md](docs/sql-examples.md): label trends with manifest step windows.
- [docs/DECISIONS.md](docs/DECISIONS.md): departures from the design.
- [docs/CURSOR_PROMPT.md](docs/CURSOR_PROMPT.md): historical v0.1 build prompt; not current agent context.
- [docs/MOVE_TO_NF_ORG.md](docs/MOVE_TO_NF_ORG.md): checklist for the move to the normalframework org.

## License

Apache-2.0. See [LICENSE](LICENSE).
