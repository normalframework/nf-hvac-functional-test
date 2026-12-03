# Execute: CDL-to-JS conformance, physics comparison and NF simulator integration

Current priority: execute [UNIFIED_SIM_TWIN_IMPLEMENTATION.md](UNIFIED_SIM_TWIN_IMPLEMENTATION.md).
It incorporates this work into the unified graph/session architecture and adds reproduced trust defects.
Its Stages 6/7 now require latest-release pinning, scoped push/PR/merge completion, migration PR cleanup
and official standalone alfalfa archival only after all replacement gates pass.
Use [UNIFIED_SIM_TWIN_REVIEW.md](UNIFIED_SIM_TWIN_REVIEW.md) for evidence. Requirements below remain
applicable where consistent; do not restart a separate competing architecture or discard existing work.

Implement and run the work below. Do not stop at another plan or prompt. Read [AI_CONTEXT.md](AI_CONTEXT.md), root AGENTS.md, `docs/SIM_BACKENDS.md`, `docs/COSIM_CONTRACT.md`, `docs/SAFETY_CLASSES.md`, `docs/AIRSIDE-RESETS.md`, `generated/obc/MANIFEST.json` and the SDK `tools/compiler/README.md` first. This task takes precedence over older handoffs that require a complete custom site case before any real NF/dashboard benchmark acceptance.

## Objective and scope

Prove that Modelica CDL algorithms translated with OBC run correctly as NF JavaScript hooks, drive a real physics model at one-minute control intervals, and produce trustworthy simulator dashboards. Preserve a data-driven route toward future field twins. BOPTEST is the preferred controls benchmark; the native worker remains a comparison/model source. Do not delete it or reopen a broad platform survey.

Inspect dirty worktrees/branches first and preserve existing changes. Work on the current feature candidates. Fix translator defects in the relevant OBC checkout and regenerate artifacts/manifests through the supported script; never hand-edit generated code. Do not merge, push, publish images or deploy production. Do not touch the separate remote BPS machine. No building or existing station/BACnet/FIN writes. An actual NF acceptance test may write only to deliberately isolated simulation fixtures on a dedicated disposable local test instance after verifying its point inventory and lack of routes to real equipment. Localhost alone is not proof of isolation. If that cannot be established, finish safe simulator/HTTP/UI work and report station acceptance blocked.

## 1. Establish exact build identity and preserve the working compiler

Locate the SDK candidate (`%TEMP%/gb76/boptest-sdk` at handoff) and current NF checkout. Record source revisions, dirty-file hashes, model/FMUs, library and compiler versions, image IDs, controller parameters and point/role mappings. Preserve the SDK in a durable reviewed location without discarding its uncommitted work; use the compiler source/evidence ZIP if needed.

Reuse the installed pinned JModelica compiler. Its first-order and upstream SimpleRC examples already compile and pass one-minute execution against the modern worker runtime. Verify receipts/artifacts rather than reinstalling randomly. The current compiler proof does not cover Buildings/Spawn. Make a bounded compile/export experiment for the exact controller/plant libraries needed, recording commands, failures, memory and runtime. If incompatible, identify the precise missing feature/exporter or license; continue existing prebuilt-model tests rather than rewriting physical equations to force compilation.

## 2. Prove controller conformance before scoring closed-loop behavior

Treat these as separate implementations: (a) independent CDL source execution, (b) OBC-generated JS (`cdl` engine), (c) the hand-ported field JS (`js` engine), and (d) the NF wrapper's execution of each. Comparing generated JS with another invocation of itself is not independent validation.

Create a reproducible identical-input/time-trace harness. Prefer the pinned CDL source compiled independently to an FMU where supported; a genuinely independent reference engine is acceptable if its source/version and event semantics are established. Do not assume the RC compiler test qualifies every controller class. Trace the exact CDL/CXF/translator chain and report any unsupported reference instead of marking it passed.

Cover pressure TrimAndRespond and SAT reset first, plus terminal request-generation inputs. Explicitly reproduce and resolve the retained 62/83 off/on-event discrepancy. Include startup delay, fan off/on, simultaneous events, request thresholds, sustained respond as well as trim, saturation, release, missing/stale inputs, process restart/state restoration, 1,441 samples and the existing seven-day capacity behavior. Avoid only no-request/trim-to-minimum traces. Run a real long trace for performance/persistence qualification; seeding a capacity-boundary state is only a boundary regression.

Use identical parameters, units, sample instants and initial state. Declare how inputs are held and whether samples are before or after event iteration. A 60-second control interval does not remove internal solver/event handling. Set comparison tolerances before inspecting outcomes. Report exact/same-time mismatches separately from timing diagnostics; shifting a trace by a sample, dropping earlier fan cycles or enlarging tolerances is not a fix. Fix the translator/wrapper/hand-port according to the actual source semantics and document intentional differences. Generated hashes and source pins must match after regeneration. Reconcile the stale generated README with the current manifest.

## 3. Run matched controller/physics experiments

First reproduce the existing bounded pilot from this repo:

```powershell
node scripts/boptest-closed-loop.mjs --url http://127.0.0.1:18080 --model sim-device/boptest/models/boptest_multizone_office_complex_air.json --engine cdl --start-time 16866000 --minutes 60 --timeout-ms 120000 --out cdl-pilot.json
```

Run the hand-ported JS and generated CDL engines in fresh equivalent sessions, with the same model, inputs, start/warmup, weather and parameters. Run the independent controller closed loop too where supported. Do not compare one controller's responses against another controller's evolving plant trace as if their inputs were identical; use the trace harness in step 2 for algorithm equivalence and fresh sessions here for closed-loop engineering outcomes.

Extend to meaningful occupied transitions and heating/cooling scenarios. Distinguish 60 simulated seconds per advance from wall-clock latency; report initialization and warmup separately. One session owner advances time. Test actual modeled response, not just input echo: duct pressure, airflow, temperatures, damper behavior, fan/coil/pump power where represented, supported recirculation and terminal maximum-cooling tests, release and recovery. Mark unsupported quantities/modes explicitly. A minimum-flow floor is not arbitrary flow tracking; a synthetic pressure/speed is not independently modeled feedback. Never add fake dynamics to make a test pass.

Retain model-limit compatibility decisions. Record requested/internal/applied/observed values and server warnings. A named benchmark policy can intersect ranges; a required site command outside supported ranges must fail qualification rather than silently change the requirement. Keep missing values missing and derived sources labeled.

Use two independently configured topologies without hook-source edits. The existing generic complex-office case is 15 zones / three AHUs and is not the 36-terminal native site preset. Do not compare their raw kWh as a site savings result. Same-site comparisons require matched source assumptions and meter boundaries; when the custom model is unavailable, report that comparison blocked and continue benchmark acceptance.

## 4. Wire and test the actual NF hook and dashboard path

After isolation is established, demonstrate the real path at 1x:

`CDL source -> OBC-generated JS -> NF hook/scheduler -> semantic roles/test command points -> BOPTEST bridge/adapter -> FMU physics -> fresh NF measurements -> rendered simulator dashboard`.

Use actual `hooks/airside.js` and shared policy/binding logic, not a dashboard-only simulation or only the stand-in client. Preserve dry-run/live gates, priorities, scope, watchdog and release semantics. Verify at least 30 consecutive one-minute intervals, enough active intervals to observe trim/respond, an override/release event and a recoverable session failure. Record command-to-measurement/UI latency and skipped/late ticks. Keep accelerated core tests separate: never accelerate the physics underneath a wall-time hook and call it equivalent.

Show model/backend/controller identity, effective parameters, active overrides, simulation time and wall time, step sequence, freshness/quality, pending/fault/stopped state, and per-check engineering verdicts. Distinguish the generated CDL engine from hand-ported JS and the JS teaching plant. Existing teaching modes can remain as explicitly labeled options; no fallback to teaching data presented as live physics.

Dashboard quantities/curves must bind through configuration and role/capability metadata. Keep measured operating points, model predictions, design curves and illustrative curves distinct. Unsupported fan/pump curves stay unsupported with the missing source identified. Capture rendered UI evidence and correlate it to raw step traces. A screenshot without a trace, or HTTP 200 without visible-data verification, is not end-to-end acceptance.

## 5. Preserve the site-twin path without blocking benchmark delivery

Keep topology/parameters and semantic roles separate from backend port names. Retain exportable model inputs, weather, transformations, sizing, source assumptions and rollback artifacts. For the custom site pilot, preserve the actual RTU/DX/gas/reheat intent; do not substitute the benchmark chiller topology under the site's name. Investigate native convergence warnings before using that model as an engineering baseline.

Future field operation starts with reviewed, shadow-mode model/telemetry comparison, not automatic actuation. Predictions filling telemetry gaps need revision, timestamps, freshness, operating envelope, calibration provenance and uncertainty or `not quantified`. Preserve real telemetry and never validate a twin against its own generated fill. No production deployment, autonomous calibration, target-edge capacity claim or native-worker retirement follows from this task.

## Deliverables and acceptance

Deliver implemented patches, a reproducible local runbook, pinned manifests/configurations, raw traces and a comparison report. Run meaningful regressions and `npm run check`; run SDK unit/live qualification for affected changes. Keep network/live tests opt-in and bounded. Update AI_CONTEXT.md and DECISIONS.md with observed outcomes.

The comparison report must separately score:

1. Independent CDL versus generated JS conformance, including every event cycle and SAT.
2. Hand-ported JS equivalence or documented intentional differences.
3. NF wrapper timing, persistence, safety and cleanup.
4. Real FMU physical response and capability coverage.
5. Actual isolated NF/bridge/dashboard acceptance at 1x.
6. Custom site/field-twin readiness, with unavailable evidence explicitly blocked.

Use PASS / FAIL / BLOCKED / NOT RUN / UNSUPPORTED per check, with commands, scope, expected values/tolerances and evidence. Do not use a single green badge to hide an unavailable reference or failed physics test. A final result may be `BENCHMARK_PATH_ACCEPTED_SITE_MODEL_PENDING`; it must not claim a qualified field twin or full G36 conformance unless the corresponding evidence actually passes.
