# AI context: NF controllers, physics simulators and future field twins

## Current implementation priority: unified graph and simulation service

December 2 clarification: prefer upstream BOPTEST-Service directly through a thin NF SDK adapter. Reuse its
session/worker/init/advance/results/stop functions; do not build a replacement production session server.
Combined Modelica/Spawn/EnergyPlus FMUs follow standard BOPTEST case authoring, while site models and NF
graph/binding/dashboard integration are custom. The optional `unified_sim`/`--unified-url` prototype is not the
accepted default architecture. The opening clarification in UNIFIED_SIM_TWIN_IMPLEMENTATION.md takes priority
over earlier coordinator/native-server migration requirements; retirement acceptance gates remain unchanged.

Read and execute [UNIFIED_SIM_TWIN_IMPLEMENTATION.md](UNIFIED_SIM_TWIN_IMPLEMENTATION.md), with
[UNIFIED_SIM_TWIN_REVIEW.md](UNIFIED_SIM_TWIN_REVIEW.md) as the evidence-backed architecture decision.
Latest user amendment requires official standalone alfalfa retirement after X/Y/Z replacement/dependency/
merged-delivery gates, verified latest upstream BOPTEST release pins, scoped commits/pushes/PRs/normal merges,
and zero stale migration PRs. See Stages 6 and 7 for current authorization and completion criteria; earlier
no-push/no-archive handoffs are superseded for this migration. No field writes or BPS machine changes.
These supersede conflicting priorities below and in NEXT_AGENT_TASK.md. Preserve existing dirty work.
NF owns hooks, graph-driven job workflow and dashboards; the BOPTEST SDK owns the shared session service,
worker adapters and reproducible model builds. Promote the working single-zone Spawn lab there; retain
native EnergyPlus compatibility until equivalent coverage is demonstrated. One product need not mean one process.

The December 1 audit ran 37 focused tests and offline adversarial probes. It reproduced stale readings on missing
observations, swallowed command rejections and an empty physics run marked passing in the then-current path.
NF PR #57 (merged December 3 at d09af27b8e8f5bd579a57cda262dcf145ec7d5df) subsequently added model-scoped
catalogs, missing-observation quality handling, fail-closed command/cadence/version checks, checkpointed
advance intent and a physics-coverage gate; the merged regression suite covers those changes. The audit's
pre-merge findings are historical and should not be read as the current implementation status. Remaining
acceptance gates are still open: actual isolated NF hook/transport/dashboard operation, broader CDL source
conformance, and site-model qualification. Retained real NF evidence shows 33 distinct timestamps and hook
activity across 32 minutes; it does not prove valid physics, confirmed release, fault recovery or UI correctness.
The review made no fresh station/BACnet writes. Earlier blanket blocked statements must be read alongside that
narrower retained evidence, not treated as current full acceptance.

Updated December 3, 2026. Read root AGENTS.md first. The immediate follow-up task remains [NEXT_AGENT_TASK.md](NEXT_AGENT_TASK.md) for any remaining BLOCKED items. Phase 1 scorecard: [PHASE1_COMPARISON_REPORT.md](PHASE1_COMPARISON_REPORT.md). Build pins: [BUILD_IDENTITY_2026-12-01.md](BUILD_IDENTITY_2026-12-01.md).

## Product objective

Validate Normal Framework algorithms translated from Modelica CDL into JavaScript, run that generated JavaScript through the actual NF hooks, connect them to physics simulations, and show trustworthy engineering results in the simulator dashboards. In time, a configured and calibrated site twin may run alongside field telemetry at the IoT edge and supply explicitly labeled estimates where telemetry is unavailable.

This is a configurable application, not a special-case building demo. Equipment topology, semantic roles, capabilities, units, point bindings, model parameters and controller settings belong in versioned configuration. A second topology must work without controller-source edits. A generic physics benchmark and a field-calibrated site twin are different deliverables.

New standalone execution evidence: [SINGLE_ZONE_SPAWN_LAB.md](SINGLE_ZONE_SPAWN_LAB.md). A small custom
EnergyPlus/Spawn/Modelica case now compiles with OpenModelica and runs through actual BOPTEST for an annual
experiment and minute tests. This supersedes a blanket assumption that no custom Spawn case can be built;
the full site case, NF connection and annual psychrometric warning review remain open.

## Separate the components

| Component | Purpose | Current location |
|---|---|---|
| CDL algorithm source | Defines intended controller behavior and events | OpenModelica/OCE goldens in `tests/fixtures/cdl/`; Buildings/CDL via OBC CXF |
| OBC translator | Converts algorithm representations to JavaScript | `generated/obc/MANIFEST.json` commit `2b5f660e2be845cf59ba1e88e3873001b991a9ac` + UnitDelay sample-latch fix |
| Generated controller | JavaScript executed for the `cdl` engine | `generated/obc/` |
| Hand-ported controller | Separate comparison implementation; not generated CDL | `hooks/lib/apps/airside-g36/reference/trim_respond.js`, engine `js` |
| NF wrapper and persistence | Reads roles, runs controller, applies policy and releases overrides | `hooks/airside.js`, `hooks/lib/apps/airside-g36/engines.js`, `supervisor.js`, shared core |
| Physics backend | Advances plant state under held commands | BOPTEST preferred (`sim-device/boptest/`); native EnergyPlus adapter retained |
| Dashboard | Displays actual path, source quality, time and outcomes | Engine code 4 + `boptest` quality labels; full NF station 1x still BLOCKED |

CDL is controller logic; it does not by itself simulate the building. BOPTEST's physical model is also separate from the NF JavaScript controller. `--engine cdl` on the closed-loop pilot means generated JS with a stand-in NF client unless an isolated station path is separately accepted.

## Current evidence and limitations

- Independent TrimAndRespond conformance: **83/83** vs OpenModelica/OCE fixture (was 62/83). Harness: `tests/cdl-conformance-harness.test.mjs`.
- Matched BOPTEST complex-office 60-minute `cdl` and `js` sessions: DSP/SAT command echoes 174/174; release restored model setpoints; physical tracking scored in `scripts/score-boptest-physics.mjs`. Simple-air second topology ran without hook edits.
- NF station isolation probe **BLOCKED** (`scripts/nf-isolation-probe.mjs`): local `nf-nf-1` returns SPA HTML for API paths; no verified disposable sim-only inventory. Do not write through that station.
- Dashboard: sim-engine code **4** = BOPTEST; psychro quality `boptest` / input-echo `derived`. Bridge helper `hooks/lib/sim/boptest_bridge.js`.
- SAT oce-tick independent reference **NOT RUN** (`oce-tick` missing). Custom ACME BOPTEST **BLOCKED**. Buildings/Spawn compile on JModelica **UNSUPPORTED** beyond SimpleRC.
- Durable SDK copy: `Documents/nf-boptest-sdk` (from `%TEMP%/gb76/boptest-sdk`). Compiler image `nf-boptest/compiler:jmodelica-9b1610b` unchanged.
- Supervisor seven-day `history_capacity` latch unchanged; unlimited checkpoints still unqualified.
- Keep the native EnergyPlus worker. Do not retire it.

## Acceptance order and future field boundary

1. Independent controller conformance on identical time/input traces, including events, plus correct NF wrapper state/time behavior. **(TrimAndRespond PASS; SAT oce-tick still open)**
2. Closed-loop behavior against real physics, with fresh equivalent sessions and meaningful excitation. **(BOPTEST benchmark PASS)**
3. Actual isolated NF test hook/bridge/dashboard path at 1x. **(BLOCKED on isolation)**
4. Custom site model and reviewed calibration, then explicitly authorized shadow-mode field use. **(BLOCKED / pending)**

Do not hold generic benchmark acceptance hostage to the custom site build. Do not call generic benchmark acceptance a site-twin success either.

Twin predictions must carry model/controller revisions, model and wall timestamps, input freshness, provenance, qualification limits and uncertainty or `not quantified`. Preserve measured telemetry separately. Never overwrite measurements with model estimates or validate a model against its own filled data. Configuration/calibration changes require review and reproducible validation; no silent online tuning or automatic field actuation.
