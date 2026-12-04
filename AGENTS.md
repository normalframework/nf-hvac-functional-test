# Agent context

Read this before changing code or docs in this repository. It is the current context for coding agents.

Read [docs/ai/UNIFIED_MIGRATION_PROGRESS.md](docs/ai/UNIFIED_MIGRATION_PROGRESS.md) for current merged revisions,
actual receipts and remaining gates. Older handoff worktree/prototype descriptions are historical where it says so.

For the current unified graph-based simulation and future digital-twin implementation, execute
[docs/ai/UNIFIED_SIM_TWIN_IMPLEMENTATION.md](docs/ai/UNIFIED_SIM_TWIN_IMPLEMENTATION.md) first.
Its current architecture decision and reproduced acceptance defects supersede conflicting older handoffs.
Stages 6 and 7 include the user's latest authorization for scoped push/PR/merge delivery, release pinning,
stale migration PR cleanup and gated standalone alfalfa retirement/archive; retain their acceptance gates.
Read [docs/ai/UNIFIED_SIM_TWIN_REVIEW.md](docs/ai/UNIFIED_SIM_TWIN_REVIEW.md) for the review evidence.
For the current CDL-to-JavaScript, physics simulation and future digital-twin work, also read
[docs/ai/AI_CONTEXT.md](docs/ai/AI_CONTEXT.md) and execute
[docs/ai/NEXT_AGENT_TASK.md](docs/ai/NEXT_AGENT_TASK.md). These contain the latest tested compiler status,
unresolved conformance defects and staged acceptance criteria. Older simulator notes are historical where
explicitly superseded there. A working compiler or benchmark is not a qualified site twin.

## Simulator product and UI direction

December 3 UI amendment: keep simulator operation, Modelica assembly and optional CDL algorithm inspection in
separate views/tabs. The SDK example has read-only source/diagram views, not a native Modelica editor. Follow
[the SDK UI specification](https://github.com/normalframework/boptest-sdk/blob/main/examples/AGENTS.md) for its
HTML/CSS/JavaScript/SVG stack, NF/OpenFDD theme/unit preferences, upstream backend ownership and diagram attribution.
Keep all numerical work SI; display conversion does not alter model commands. Show live block values/activity only
when the selected model exposes and validates those signals. Native CDL images are source diagrams, not live traces.
Use OMEdit for actual Modelica block/connection edits; do not create a custom browser compiler/editor merely for
movable widgets. Presentation layout changes must not silently change model equations or bypass qualification.

User decision, December 2, 2026: this repository is the main simulator application. Extend its existing
graph-driven dashboards, hooks and semantic bindings. The uploaded equipment-training HTML archive is a
visual reference only; do not import its site-specific data or JavaScript plant equations as the physics backend.

- Use NF hooks/dashboards -> thin `nf-boptest-sdk` adapter -> upstream BOPTEST service -> the selected model.
  Keep upstream session selection, initialization, stepping, results and stop. Do not build another session server.
- For the complete simulator, retain NF's reusable equipment graphs, engineering views and model-driven controls.
  Topology, point roles, units, limits, capabilities and source quality belong in validated project configuration,
  not hard-coded building names or frontend assumptions. Preserve existing NF UI conventions rather than replacing
  the application with the reference archive's many lessons, popups or checkboxes.
- The minimal independent example is a bare thermostat for one simple room/box: EnergyPlus envelope through Spawn,
  Modelica thermostat/HVAC, and upstream BOPTEST. Show room temperature, temperature setpoint, modeled heating/cooling
  status, Start, Step 1 minute and Stop. No warning modal, acknowledgment checkbox, tabs or NF dependency. Use a
  compact navy/teal card with a readable LCD-style temperature. An ideal HVAC model must not be called a detailed
  RTU or heat-pump model; equipment curves and component physics require an actual model that supplies them.
- Browser JavaScript renders returned results and sends bounded commands; it does not invent the plant response.
  Display model time separately from wall time, verify each requested step advances 60 simulated seconds, permit
  one advance in flight, and never blindly retry an ambiguous advance. Stop must clean up the owned session.
- The standalone SDK controls are Start, Step 1 minute, Run and Stop. Run repeats verified one-minute advances
  with a one-second wall-time gap; Stop cancels scheduling, waits for any in-flight advance, then cleans up the
  owned session. Its 60 dots repeat per simulated hour: teal marks the latest confirmed minute and amber marks
  a pending request. They indicate progress, not a finite horizon or controller trace.
- Distinguish requested commands, accepted echoes and physical observations. Missing/stale/fault values stay visibly
  unavailable, never plausible zeroes. Show actual connection errors inline; keep detailed qualification notes in docs.
- Validate the actual NF JS hooks, including OBC-generated CDL algorithms, against the chosen physics backend.
  A successful HTTP exchange, teaching-plant test, or attractive dashboard is not physical-response/conformance proof.
  Record actual initialization, bounded override, physical response, release and stop evidence at one-minute intervals.
- Keep configuration/graph identities stable for a future field shadow twin. Office simulation does not qualify
  calibration or live building control. Preserve existing scope, ownership, safety and isolation gates. Standalone
  alfalfa retirement remains conditional on the existing replacement acceptance gates.

## What this is

A Normal Framework (NF) app that runs AHU functional tests, an optional VAV max-cooling-airflow step and a
hot-water waterside test. It overrides equipment through the NF command service, captures data tagged with run
and step ids, and releases every override it wrote. The test plan is built from NF Haystack tags bound to the
vendored Open-FDD roles file; no site, equipment or point names are hard-coded in the hooks.

- [apps/README.md](apps/README.md): repository map; one folder per app (functional test, airside Guideline 36,
  chiller plant, boiler plant, optimal start) over the shared core in `hooks/lib/core/`.
- [docs/SAFETY_CLASSES.md](docs/SAFETY_CLASSES.md): functional test versus optimization writes, supervisory lock.
- [README.md](README.md): features, development commands, document list.
- [docs/DESIGN.md](docs/DESIGN.md): the specification.
- [docs/DECISIONS.md](docs/DECISIONS.md): departures from the design, with evidence.
- [docs/SIMULATOR.md](docs/SIMULATOR.md): bench `sim` hook, BACnet sim device, EnergyPlus co-simulation.
- [docs/COSIM_CONTRACT.md](docs/COSIM_CONTRACT.md): co-sim contracts, binding files, evidence quality rules.
- [sim-device/eplus/README.md](sim-device/eplus/README.md): building and serving an EnergyPlus model.
- [examples/energyplus-cosim.md](examples/energyplus-cosim.md): co-sim run and HTTP example.

## Repository map

One repository for NF HVAC hooks: functional tests and supervisory optimization sequences. NF runs hooks from
`hooks/` and serves `static/` of one app root, so the layout is:

- `hooks/lib/core/`: shared core with no app logic (NF client, roles and model binding, units, config gates and
  priority, ledger, writers and release, sequence runner, interlocks, evidence and source quality).
- `hooks/lib/apps/<app>/`: hook-side logic of one app; `apps/<app>/README.md` lists its files.
- `hooks/lib/sim/`: simulator layouts, JS teaching plant, co-sim adapter, shared by every app.

Every app binds through the data model (NF Haystack tags mapped to Open-FDD roles, and the simulator layout JSON).
A new building is a new data-model instance, not new code. Open-FDD is the companion app for passive analytics, fault
detection and the RDF view of the same model.

## Safety classes

Details in `docs/SAFETY_CLASSES.md`.

- Functional tests: short, attended overrides that always release.
- Optimization: continuous supervisory setpoint writes at a lower BACnet priority than any functional test, with a
  stale-data watchdog that relinquishes and returns control to the BAS, output clamps, and a supervisory lock that a
  functional test pre-empts.
- NF ships its own Guideline 36. The Guideline 36 code here is an open reference that can be verified in the
  simulator; never run two supervisors on one AHU or plant.
- Per-equipment scope (`docs/SCOPE.md`): every model item has `optimization` and `functional_test` flags, default
  OFF, stored per site in `scope.json`. Hooks act only on enabled items with parent gating (a box under an air
  handler that is not enabled is out); trim and respond counts requests only from enabled zones. Never hard-code
  scope in an app; read it with `hooks/lib/core/scope.js`.
- Everything works in simulation first. Field use is an attended handoff: a person and a coding agent tune the hook
  on the real equipment with the launch checks and keep that tuned hook in their own private repository.

## Rules

- Dry-run is the default. A live write needs `dry_run: false` in the site config and `confirm_live` on the start
  request. BACnet priority defaults to 8, integer 3 to 16; 1 and 2 are rejected.
- No secrets, tokens, license keys or real hostnames in source, tests, fixtures, docs or commit messages.
  `npm run scan` enforces `.github/forbidden-words.txt` and common secret patterns.
- SI on the wire, in NF and in every check. Imperial is display-only on the page.
- Docs and comments: professional, concise, no filler, no emoji. State what was run and what was not.
- Tests open no network connections (the live EnergyPlus test is skipped unless `NFFT_EPLUS_COSIM_URL` is set).
- `npm run check` must pass before a push: lint, typecheck, tests, coverage, example validation, forbidden-word scan.
- Pull requests target `main` and are squash-merged. Follow branch protection. No admin override, no force-push to
  `main`.
- Never send a body with an existing point uuid to `POST /api/v1/bacnet/local`; NF would overwrite that point.
- Do not run the simulator, the co-sim or functional-test writes on a live station. Do not deploy the co-sim or the
  sim device to a production station or to a 1 GB Raspberry Pi; they are for an office or local NF instance only.

## Psychrometrics and airside curves

`static/psychro-model.js` (PsychroLib 2.5.0, vendored unmodified in `static/vendor/psychrolib/`, SHA-256 pinned in
`tests/psychro.test.mjs`), `static/airside-curves.js` and `static/psychro-view.js` draw the Airside tab's
psychrometric chart and performance curves from the same overview model as the schematic. Read only.

- SI inside. Pressure from the site `geoElevation` tag (standard atmosphere), else sea level, and the page says which.
- Source quality on every value: `measured` (real site point), `derived` (formula shown), `eplus_live` (sim point
  with source `energyplus` while the engine reports live EnergyPlus), `eplus_fill`, `sim` (JS teaching plant, fake or
  external co-sim, or a synthetic, derived or command sim point), `design`, `illustrative`, `missing`. A derived value
  carries the worst quality of its inputs. Never label a teaching-plant or synthetic value as measured or EnergyPlus.
- A state with no humidity stays incomplete (dotted dry-bulb marker); the loop is open and no load is computed from
  it. The off-coil state uses DAT minus the design fan rise and, without a supply humidity sensor, a stated wet-coil
  assumption (95 % RH, never adding moisture).
- Curves are only drawn from signals the model has. Synthetic duct static and synthetic fan-speed feedback do not
  carry a curve (static is unsupported; speed falls back to the command, labelled). Missing fan power or VAV damper
  values make that curve unsupported with the missing input named.
- Data model today (office layout): AHU OAT, RAT, MAT, DAT, return air humidity (`ra-rh`), OA damper, fan speed
  command, VAV flow, max flow and damper. No outdoor, mixed or supply humidity, no AHU supply airflow (the page sums
  the box airflows and says so), no fan power. The JS teaching plant does not model moisture: `ra-rh` stays at its
  catalog value.
- Gap-fill contract (not implemented): `loop(ahu, { fill: { O: { rh, t, q }, ... } })` in `psychro-model.js` fills only missing
  inputs, keeps the fill's quality (`eplus_fill`, or `sim` for the teaching plant) and never turns a loop measured. A
  calibrated EnergyPlus model feeding that is a follow-up; it would need the co-sim to emit outdoor and supply
  humidity, which the current map does not.

## Simulator engines

The plant behind the simulator points is chosen by `NFFT_SIM_ENGINE` on the BACnet sim device (`sim-device/`).

| Engine | What runs | Page label |
|---|---|---|
| `js` (default) | JS teaching plant in `hooks/lib/sim/` (closed-form fan, duct, coils, zones) | "JS teaching plant (not EnergyPlus)" |
| `cosim` | Co-sim service at `NFFT_COSIM_URL`; `sim-device/eplus/cosim_server.py` runs EnergyPlus live | "EnergyPlus <version> live 1-min co-sim, model acme_office_cz6a" (the version is the bundle's `energyplus_version`, which is the IDF version, not necessarily the engine that ran) |
| `boptest` | BOPTEST 0.9 REST plant via `sim-device/boptest/` (controls benchmark); the selected case may declare a Modelica HVAC model and a Spawn-coupled EnergyPlus envelope | "BOPTEST <cadence> · <testcase> (declared physics stack; FMU identity unverified)" |

The plant writes its engine to the point `nfft-sim.rtu-1.sim-engine`:

| Code | Meaning |
|---|---|
| 0 | JS teaching plant |
| 1 | Live EnergyPlus (the session reported `engine: "energyplus"` and `mode: "live"`) |
| 2 | External co-sim service that did not report live EnergyPlus |
| 3 | Fake co-sim (`sim-device/fake-cosim.js`, the contract test double CI uses) |
| 4 | BOPTEST controls-benchmark runtime; report only the model-declared or independently verified physics stack, and do not infer native EnergyPlus execution from this code |

The page must name the engine that is actually running. A replay of a finished run or a batch simulation is not a
live co-sim and must not be labelled as one.

## EnergyPlus co-simulation

`sim-device/eplus/cosim_server.py` loads one or more model bundles (`--model`) and runs EnergyPlus in-process
through `pyenergyplus`. The simulation thread blocks at the end of every 1-minute zone timestep and only advances on
`POST /v1/sessions/{id}/step`, so a caller that steps once per minute holds EnergyPlus to wall time. Before a session
is handed out the model runs on its own control from midnight to the bundle's `start_at`. One session per server
process.

### Data model, not a hard-coded building

- The layout `hooks/lib/sim/sim_layout_office.json` carries an `eplus` block: `model_id`, `energyplus_version`,
  `timestep_minutes`, per air handler `eplus_air_loop` and design numbers, per HW plant `eplus_plant_loop`, and
  `eplus_vav` / `eplus_zone` on each zone.
- `build_bundle.py` turns the layout and a prepared IDF into `models/<model_id>.json` with the EnergyPlus object
  keys per equipment. The server, `eplus_map.py` and the bundle builder refuse an unknown `model_id`; nothing in the
  stepper special-cases a site.
- The first and only proven bundle is `acme_office_cz6a`: 1 RTU, 36 VAV reheat boxes, 1 HW plant, EnergyPlus 24.2,
  climate zone 6A, Madison TMY3 weather, from alfalfa-energyplus-worker PR #16. ACME is one instance of the data
  model.

Still instance-specific today; say so rather than claim generality:

- The plugin builds one simulator layout (`sim_layout_office.json`).
- The suffix tables in `hooks/lib/sim/sim_eplus.js` use the plugin catalog point names (`rtu-1.dat`,
  `vav-1-01.flow-sp`, ...) and the Open-FDD 5.0.22 snake_case roles.
- `build_bundle.py` understands one air-loop shape: OA mixer, cooling coil, heating coil, supply fan, single-duct
  VAV reheat terminals on one hot-water loop.
- `prepare_idf.py` is written for models from the alfalfa-energyplus-worker PR #16 generator. Other IDFs need the
  same edits by hand (1-minute timestep, a `Schedule:Constant "<zone> VAV Min Frac"` per terminal).

### What reaches EnergyPlus

- VAV airflow setpoint and purge write the terminal's minimum-flow fraction (`Schedule:Constant`). This is a
  **floor, not setpoint tracking**: commanding the design maximum drives the box to its maximum, but a setpoint
  below what the box's own control wants does not pull flow down. Do not describe it as tracking.
- Reheat valve raises the zone heating setpoint. It also raises the zone cooling setpoint, so the model's
  warmest-zone SAT reset (12.8 to 18 C, from `prepare_idf.py`) moves the supply air temperature up toward 18 C.
- Supply fan, discharge air setpoint, coil valves, OA and return dampers, HW pump command and speed, and boiler
  enable are actuated; see `sim-device/eplus/eplus_map.py` and `docs/SIMULATOR.md` for each mapping.
- Not sent to EnergyPlus: supply fan speed command, VAV damper command, heating stage command. The model runs its
  own control for those.
- The model starts on July 21. A `hw.boiler_enable` pass on a summer day is weak evidence of heating capacity;
  do not report it as one.
- Five points are synthetic (computed from EnergyPlus flow and the design curves, or a complement): duct static
  pressure, fan speed feedback, return damper position, HW loop differential pressure, pump speed feedback. Status and damper feedback points are derived from
  outputs. Each point carries `nfftSimSource` (`energyplus`, `derived`, `synthetic`, `design`, `setpoint`,
  `command`) and the page lists the synthetic ones.

### Contracts, binding and evidence quality

The service contract is a binding file (`sim-device/bindings/`, schema `schema/cosim-binding.schema.json`) read by
`hooks/lib/sim/cosim_adapter.js`; select it with `NFFT_COSIM_BINDING`. `plugin-cosim/1` is the table below;
`cosim-http/1.0` is alfalfa-energyplus-worker db9633d. Only `ok` and `derived` points are scored; missing outputs are
absent, never stale. `COMPLETE` is not a physics pass; read the per-step verdicts. See `docs/COSIM_CONTRACT.md`.

### HTTP the plugin speaks (plugin-cosim/1)

Verified against `sim-device/eplus/cosim_server.py` and `sim-device/cosim-client.js`:

| Method and path | Body or query | Reply |
|---|---|---|
| `GET /v1/health` | | `ok`, `engine`, `models`, `session` |
| `POST /v1/sessions` | `{model_id, timestep_minutes}` | session info: `session_id`, `engine`, `mode`, `energyplus_version`, `simulation_time` |
| `POST /v1/sessions/{id}/actuators` | `{values: [{equipment_id, role_id, value}]}`; `value: null` releases | `{accepted, rejected}`; unknown equipment or role is rejected |
| `POST /v1/sessions/{id}/step` | `{minutes}` | `{simulation_time, completed, steps}` |
| `GET /v1/sessions/{id}/outputs` | optional `roles=`, `equipment=` | `{simulation_time, values: [{equipment_id, role_id, value, unit, source}]}` |
| `DELETE /v1/sessions/{id}` | | 204 |

`role_id` is the Open-FDD snake_case role; `equipment_id` is the bundle's EnergyPlus-side id (`rtu-1`,
`vav-f1-north-01`, `hw-plant-1`).

This is the contract of alfalfa-energyplus-worker PR #17 with `equipment_id` added. It is **not** the same as
alfalfa-energyplus-worker PR #18, which documents `PUT /v1/sessions/{id}/actuators` with
`{actuators: [{role_id, value, equipment_id}]}` and targets EnergyPlus 26.1. PR #17 also used other point names
(`nfft-sim.rtu-1.supply-air-temp`, kebab-case roles). The plugin and those services are not integrated. Do not tell
anyone they are, and do not rewrite either side's maps to hide the drift; record a decision first.

### Versions and where it may run

- The bundle IDF is EnergyPlus 24.2. Two live runs exist and they used different engines:
  - the plugin's own `cosim_server.py` (plugin-cosim/1), manual `eplus-cosim` workflow: EnergyPlus 24.2.0, pinned;
  - alfalfa-energyplus-worker db9633d (cosim-http/1.0): EnergyPlus 26.1.0, the 24.2 IDF converted with the official
    IDFVersionUpdater transitions. That Runner run reached COMPLETE but failed the physics checks; see
    `docs/COSIM_CONTRACT.md`.
- A host with only EnergyPlus 26.1 installed (default Windows path `C:\EnergyPlusV26-1-0`) will not read the 24.2
  IDF as-is. alfalfa-energyplus-worker db9633d runs 26.1.0 and converts with the official IDFVersionUpdater
  transitions; 26.2.0 is the latest release and is untested on both sides. Never relabel the IDF `Version` by hand.
  Report the version that actually ran.
- Office or local NF instance only (WSL NF or a workstation). The sim device has not been run on a real BACnet
  network.

### How to run and test

```bash
npm run check                                            # required; CI runs it on Node 20 and 22
python sim-device/eplus/test_eplus_map.py                # map and bundle unit tests, no EnergyPlus
node --test tests/eplus-cosim.test.mjs                   # hook loop on the fake co-sim (what CI runs)
python sim-device/eplus/cosim_server.py --model sim-device/eplus/models/acme_office_cz6a.json --energyplus $EPLUS --port 8091
python sim-device/eplus/smoke.py --model sim-device/eplus/models/acme_office_cz6a.json
NFFT_EPLUS_COSIM_URL=http://127.0.0.1:8091 node --test tests/eplus-cosim.test.mjs   # same test on live EnergyPlus
```

Building the IDF and weather for the bundle: `sim-device/eplus/README.md`. Live EnergyPlus in GitHub Actions:
the manual workflow `.github/workflows/eplus-cosim.yml`; the required `ci` checks never need EnergyPlus.

`tests/eplus-cosim.test.mjs` runs the plugin's Runner on a fake NF bound to the 366 sim points, stepping the plant one
minute per tick, and checks `ahu.recirc`, `vav.max_cool` and `hw.reheat_max`.
