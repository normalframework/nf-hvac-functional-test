# NF unified simulation and twin application: review and decision

December 1, 2026. Reviewed current local source and retained run records; ran 37 focused tests and isolated adversarial probes. No NF/BACnet/field writes, service changes, commits or deployments. Runtime fixes below are requirements for the implementation handoff, not changes made by this review.

Subsequent user amendment: the current implementation handoff now requires latest-release verification/pinning,
normal push/PR/merge delivery, cleanup of stale migration PRs and official standalone alfalfa retirement/archive
after its X/Y/Z replacement gates. This report's baseline findings remain evidence; its earlier migration
staging must be read alongside Stages 6/7 of `UNIFIED_SIM_TWIN_IMPLEMENTATION.md`.

## Decision

Build **one NF engineering application with one project graph and one simulation/twin session API**, backed by replaceable, isolated workers. Keep NF hooks and dashboards in `nf-hvac-functional-test`. Develop the reusable simulation service, adapters, model build/registry and deployment tooling in `normalframework/boptest-sdk`. Promote the single-zone proof of concept into that SDK as a reproducible example and regression case, rather than maintaining a third product.

Use BOPTEST to run control-testing cases, including combined Modelica/Spawn/EnergyPlus FMUs. Retain the native EnergyPlus worker behind a compatibility adapter for existing site models, native IDF/batch uses and comparison until replacement is qualified. Do not copy the entire native worker into the NF plugin or discard its model assets now. Separate processes/containers are appropriate; users should operate one product, without maintaining separate site models, clocks, binding logic and dashboards for each backend.

This is a recommended architecture, not an upstream BOPTEST feature claim. BOPTEST is a control-benchmark runtime/API around building emulators; its complex-office case already uses EnergyPlus envelopes coupled to Modelica HVAC through Spawn. It does not automatically convert every IDF or replace project authoring, calibration and field integration. [BOPTEST overview](https://ibpsa.github.io/project1-boptest/index.html), [0.9.0 release](https://github.com/ibpsa/project1-boptest/releases/tag/v0.9.0).

## What is actually present

| Part | Actual responsibility and evidence | Limit |
|---|---|---|
| NF application | Hooks, safety/priority/scope policy, Haystack/Open-FDD bindings, graph-derived displays, functional-test runner, JS and generated-CDL controllers | Multiple adapter-specific model/binding paths remain; full simulator/field unification is not implemented |
| NF BOPTEST SDK | Upstream BOPTEST service, worker, BACnet bridge and tooling | Integration repository, not another physics engine. Local durable copy is not currently a working Git checkout |
| Native EnergyPlus worker | Site-model generator/bundles, native EnergyPlus API stepping and artifact export | Its pressure/speed proxies and terminal min-flow-floor semantics cannot validate every VAV/plant sequence |
| Existing office BOPTEST cases | Real physical benchmark FMUs; accelerated generated-JS/hand-port controller runs | Generic 5-zone/15-zone cases are not the 36-terminal site model |
| New single-zone lab | Actual upstream BOPTEST TestCase running a newly compiled Modelica/Spawn/EnergyPlus FMU, annual and minute experiments | Ideal HVAC and G36 zone subsequence only; no NF JS connection/direct actuator override ports; annual psychrometric warnings remain |

Spawn is the coupling layer: EnergyPlus supplies envelope/surface heat transfer while Modelica can provide the air/HVAC/control model. The supported EnergyPlus version belongs to that coupled stack; our demonstrated Spawn case uses 9.6, while the separate native reference uses 26.1. Different versions are not inherently fraudulent, but must be visible and qualified as distinct models. [Buildings coupling guide](https://simulationresearch.lbl.gov/modelica/releases/v9.1.1/help/Buildings_ThermalZones_EnergyPlus_9_6_0_UsersGuide.html).

## Reproduced misleading-success paths

Paths below are relative to `C:\Users\ben\Documents\nf-hvac-functional-test`. Line references describe the reviewed snapshot; hashes are in the evidence bundle.

### High: a partial benchmark can look like the entire office twin

`sim-device/boptest/office_map_simple_air.json:4` explicitly maps one AHU and only five boxes into the office catalog; it says unmapped values remain unchanged. `step_boptest.js:152` spreads the prior values into the next snapshot and skips missing observations. It then labels the mapped AHU BOPTEST and advances its clock.

An isolated probe with an empty new observation retained a mapped zone temperature of 99 and an unmapped zone temperature of 88, while reporting engine 4 and a new simulation clock. These were injected diagnostic numbers, not actual building temperatures. The generic backend itself can mark missing values correctly; this outer bridge reintroduces stale numeric data and loses its quality.

Fix: expose only graph nodes/points represented by the selected model, or mark every unsupported/missing point explicitly with quality and original source timestamp. Never stamp a whole catalog fresh because an AHU engine point changed.

### High: rejected commands can silently preserve an earlier active hold

`sim-device/boptest/step_boptest.js:140` catches a failed hold and continues. The probe requested 9,999 Pa with a previous 120 Pa hold. Range validation rejected the new request, but the model retained 120 Pa while the returned commandable present value still said 9,999 Pa. No rejection was exposed by this wrapper.

Fix: record requested/accepted/applied/observed separately, surface rejection and execute an explicit fault/release policy. A retained hold must never be mistaken for acceptance of the new command.

### High: the physics scorer passes an empty experiment

`scripts/score-boptest-physics.mjs:56` bases its exit status on run failure and echo equality. Physical error metrics are calculated but have no acceptance bounds. Zero holds equal zero matched echoes.

A fabricated empty **input fixture** with zero steps, no observations and no release produced `echo.pass: true` and exit code 0. No fabricated data were sent to a real service. This proves the scorer is not presently a physical-acceptance gate. Existing physical measurements may be real; the pass criterion is too weak.

Fix: nonzero required coverage, predeclared physical criteria, excitation, response/settling behavior, release and recovery. Missing evidence must be NOT RUN/UNSUPPORTED/INCONCLUSIVE rather than a vacuous pass.

### Medium/high: the retained NF 1x result is narrower than its label

Newer retained evidence now reports 33 distinct status ticks over 1,928 seconds, engine 4 and writes. This supersedes the older Phase 1 report's blanket statement that isolation/1x were blocked. This review did not re-run or authorize a live station test.

However, `scripts/boptest-nf-1x.mjs` accepts a previously saved isolation JSON, uses fixed container/point paths, and passes on status timestamps, engine code and at least one write. Its final pass condition does not require its own fault/recovery flags, release evidence, 30 consecutive correctly spaced plant steps, physical measurements or a rendered dashboard. Retained summary has `fault_seen: false` and `recover_seen: false`.

Treat it as retained evidence of real-time hook/bridge activity, not complete end-to-end engineering acceptance. A filename containing PASS or a local endpoint is insufficient proof of current station isolation.

### Medium: restart state is not authoritative raw plant evidence

`step_boptest.js:105` resumes by URL/model ID without checking graph/model/config/FMU hashes or the actual server step. It writes state non-atomically twice. Near line 213, it reconstructs a source fan-power value as threshold+1 or zero from a derived on/off status; that is invented cache data, not the raw physical measurement. Concurrent processes can also race ownership/state.

Fix: one leased session owner, atomic checkpoints, immutable artifact/config identity, server-time/step validation, and original raw observations or explicitly derived state. Never reconstruct a measurement and present it as measured raw evidence.

### Other implementation gaps

- `hooks/lib/sim/boptest_bridge.js:42` reads `model.step_s`, but the schema uses `step_seconds`; its label can silently fall back to one minute. Clock labels must follow actual verified cadence.
- The model schema describes itself as backend-neutral but currently allows only `boptest`; the native co-sim contract and model catalog remain separate.
- Graph-derived UI support is real in `static/model-source.js`, but hook-side `hooks/lib/core/model/rdf.js:10` deliberately rejects RDF input. There is no complete unified graph-authoring/compiler pipeline yet. Do not re-enable an unsafe Turtle splitter just to claim graph support.
- `sat-identical-trace.mjs` can locate an OCE binary but does not execute an independent SAT reference; it compares JS implementations/replays. Existing docs correctly mark the independent SAT reference NOT RUN. Syntax or self-consistency is not source-algorithm conformance.
- `C:\Users\ben\Documents\nf-boptest-sdk` contains source plus a valid Git bundle, but no functioning repository metadata (`git status` fails). A clean-checkout workflow must materialize that bundle/checkout and preserve dirty patches, rather than treating the copy as a reproducible branch.

## Evidence of genuine progress

The focused current tests all passed: 37 tests covering backend, bridge, mapping, CDL fixture and shared graph sources. The 83-sample TrimAndRespond fixture now matches generated JS, including its off/on cases; that does not establish every G36 sequence or constitute a new Modelica reference execution in this review.

The new single-zone lab proves small coupled model compilation and execution is feasible with OpenModelica 1.27.1, MSL 4.0.0, Buildings 9.1.1 and Spawn 0.4.3. Its coupled year ran 8,760 hourly BOPTEST advances; minute runs and first-day interval comparison passed. BOPTEST internally uses 30-second FMI substeps, EnergyPlus uses 60-second zone intervals. The lab's annual psychrometric warnings, ideal HVAC and absent NF/direct-actuator integration remain explicit limits. It is a useful seed case, not a ready site twin.

## Recommended application architecture

```mermaid
flowchart TD
    UI[NF engineering UI and shared dashboards] --> API[Project graph and session API]
    NF[NF hooks and generated JS] --> API
    API --> G[Versioned job graph and bindings]
    API --> O[Session clock and command coordinator]
    O --> B[BOPTEST model worker]
    B --> F[FMU: Modelica HVAC and CDL plus Spawn envelope]
    F --> E[EnergyPlus envelope]
    O --> N[Native EnergyPlus adapter: retained compatibility]
    O --> H[Replay or fault-injection worker]
    F --> TS[Time-series observations and run evidence]
    N --> TS
    FIELD[NF field telemetry] --> TS
    TS --> UI
    G --> BUILD[Offline model and controller build pipeline]
    BUILD --> F
```

The field command path remains inside NF's existing policy, scope, priority and write gates. The simulation service must not become an unrestricted field-write proxy. A shadow twin consumes field measurements/actual commands and produces separate predictions; it does not issue control commands merely because a dashboard can step a simulation.

### Repository ownership

| Repository | Owns | Avoid |
|---|---|---|
| `nf-hvac-functional-test` | NF hooks, job workflow/graph UI, policies, dashboard components, NF transport adapters and acceptance tests | Embedding another physics server, hard-coded site layouts or an alternate field-control stack |
| `normalframework/boptest-sdk` | Generic simulation/twin API, session coordinator, process-isolated workers, BOPTEST/native adapters, model registry/build manifests, reference examples and reusable NF integration | Forking BOPTEST's physics/runtime or depending permanently on a Codex scratch directory |
| `alfalfa-energyplus-worker` | Retained native site model sources and compatibility implementation until acceptance/migration | Developing a second permanent competing user-facing simulation product for the same NF workflow |
| Single-zone lab | Promote sources, build recipe, warnings and tests into the SDK | Shipping its global singleton HTTP server as the multi-user platform |

## Graph-first engineering workflow

Use a versioned project graph to describe site/spaces/zones, physical equipment/components, fluid/air connections, points/quantities/units, assigned controllers and model capabilities. Keep physical topology separate from scope containment and transport addresses. Connect points to equipment and equipment to served zones; attach parameter provenance and uncertainty. NF Haystack/Open-FDD roles and the existing 223-derived visualization are the starting point, not something to replace wholesale with a new vocabulary.

Brick's distinction among `hasPoint`, `hasPart`, `feeds` and controller relationships is useful guidance; Haystack `siteRef`/`equipRef` provides existing NF-compatible identity context. Preserve these meanings and map explicitly rather than introducing a second inconsistent graph. A dedicated graph database is not required for the first release: validated canonical data, stable IDs, explicit relations, immutable revisions and a reproducible RDF/graph projection matter more. [Brick relationships](https://docs.brickschema.org/brick/relationships), [Haystack points](https://project-haystack.org/doc/docHaystack/Points).

For each job:

1. Import building records and build a sparse reviewed graph. Mark geometry, loads, schedules, capacities, curves and sequences as documented, measured, derived or assumed. Unknowns remain unknown.
2. Choose an equipment/control template, attach the intended sequence and review required roles/capabilities. A graph alone does not establish geometry, correct sizing or a buildable model.
3. Generate/prepare the appropriate envelope, Modelica HVAC/control and backend bindings. Register immutable artifacts and compatibility as one qualified stack.
4. Independently compare CDL and generated JS on identical time/input traces, then run closed-loop tests using fresh equivalent physical models.
5. Exercise accelerated minute steps with one simulation-clock owner; separately validate the actual NF scheduler/transport at real time. Use the same dashboard/semantic point schema.
6. At the site, reconcile discovered equipment/points with project IDs, review wiring/scaling/polarity/safety and run shadow mode first. Preserve the dashboard and physics model, replacing the binding and timing mode rather than rebuilding the UI.
7. Calibrate reviewed parameter revisions against measured telemetry, validate on held-out periods, and report uncertainty/coverage. Compare predicted curves with measured operating points; do not promote design/illustrative curves or fitted values to actual measurements.

The office workflow can remove much repeated integration work. No evidence supports promising that every building arrives '90% commissioned'; coverage and remaining field tasks must be explicit.

## Immediate implementation order

1. Repair stale/missing/partial-model and rejected-command behavior; make acceptance checks fail on absent evidence.
2. Materialize the SDK checkout and promote the coupled seed case with build/runtime pins and diagnostic status.
3. Introduce one graph/session contract and coordinator; wrap existing backends rather than rewriting them together.
4. Add direct heat/cool actuator overrides to the seed case so external generated NF JS can truly replace the internal controller. Compare both implementations on the same inputs before separate closed-loop runs.
5. Deliver one graph-driven vertical slice through real isolated NF hooks and the existing dashboard, with fault/release/recovery and UI evidence. Demonstrate a second topology without source edits.
6. Extend reusable VAV/plant templates and the configured site model only after those gates pass. Then develop reviewed field-shadow and calibration workflows. Retire native functionality only with an explicit coverage and rollback decision.

## Evidence location

`NF_UNIFIED_TWIN_AUDIT_EVIDENCE_2026-12-01.zip` contains the isolated probe, its result, empty-run scorer result/exit code, focused-test log, source hashes/locations and a compact retained NF activity summary. It contains no station credentials or full station inventory. All fresh probes used doubles/local files and performed no real HTTP/OT writes.
