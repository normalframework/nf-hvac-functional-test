# Cursor implementation task: one graph-driven NF simulation and twin application

Current execution state is in [UNIFIED_MIGRATION_PROGRESS.md](UNIFIED_MIGRATION_PROGRESS.md). It supersedes
historical checkout locations, prototype paths and preliminary test counts below. The SDK is now a real Git
checkout, the direct NF adapter is merged, and SDK graph validation lives in `project_model/graph.py`.
The custom coordinator/client prototypes are not production dependencies. Retirement gates below still apply.
As of December 3, 2026, NF PR #57 is merged at `d09af27b8e8f5bd579a57cda262dcf145ec7d5df`; the SDK PR #3
implementation is pushed at `0f799b6`. Its optional Modelica observation diagram, light/dark presentation and
SI/IP display follow-up remain pending; numeric commands/results stay in K/SI. The coupled REST,
plain-thermostat and G36 browser receipts are recorded in the SDK's
[`docs/SINGLE_ZONE_QUALIFICATION.md`](https://github.com/normalframework/boptest-sdk/blob/0f799b6/docs/SINGLE_ZONE_QUALIFICATION.md).
These bounded example receipts do not waive the X/Y/Z retirement or NF site/dashboard acceptance gates.

## Current architecture clarification: reuse upstream BOPTEST

December 2, 2026: the user clarified that the combined Modelica/EnergyPlus solution should primarily use the BOPTEST framework, with minimal custom infrastructure. Implement **NF hooks/dashboards -> thin NF SDK adapter -> upstream BOPTEST-Service -> standard test-case FMU (Modelica/Buildings + Spawn + EnergyPlus where needed)**. Upstream already supplies service sessions, test selection, worker execution, initialization, stepping, results and stop; do not rebuild those features as another production session server.

This clarification supersedes earlier language below requiring a new SDK coordinator/session API or importing the native server as the preferred architecture. Keep graph/job metadata, semantic bindings, controller-time integration, quality/safety checks and engineering qualification in the NF application/SDK as needed. A common project graph does not require replacing the upstream runtime API. Site-specific Modelica/Spawn model authoring and FMU compilation are normal custom BOPTEST test-case work; they are not automatically supplied by BOPTEST and must remain explicit.

The experimental `unified_sim` service and `--unified-url` NF client created during this execution are optional prototypes, not accepted production dependencies. Keep direct BOPTEST as the default. Do not expand or ship a second session service without documenting a concrete upstream gap and a reviewed need. Preserve experimental files and review findings; do not delete other work to conceal the change. Native worker source inventory/copies are migration research, not an accepted replacement server. Prefer migrating required model assets/capabilities into qualified BOPTEST cases; a temporary native compatibility path must remain explicitly temporary and must not be relabeled standard BOPTEST.

The X/Y/Z retirement, published-release pinning, tests, commits/PRs/merges and no-stale-migration-PR gates still apply. Do not archive alfalfa until required use cases are actually replaced and accepted. Correct user-facing docs to distinguish upstream framework, standard libraries, custom building models and custom NF integration. Never describe all four as unmodified BOPTEST.

Execute this task in the local NF and SDK worktrees. Deliver working, tested changes and measured results, not another architecture-only proposal. This is the current continuation priority; earlier CDL/physics handoffs remain technical requirements where consistent with this task.

User amendment: complete the official alfalfa server phase-out, release upgrade, commits, pushes, PR review/merge and migration PR cleanup described below. These are required outcomes, not optional future suggestions. Prioritize a working accepted migration over expanding the template catalog. Do not weaken acceptance criteria to meet urgency.

## User outcome

An engineer creates a job in the office, imports basic building records, draws/reviews its equipment graph, selects reusable HVAC and control templates, and tests the actual NF JavaScript hooks against physics at accelerated one-minute control intervals. The same graph-based dashboards and semantic point identities later support real-time field telemetry and a reviewed shadow twin. Field commissioning and calibration are explicit engineering activities, not assumed complete because office tests pass.

Build one product and one project/session contract. Multiple isolated engine processes are acceptable. Do not force a physics engine into the NF JS plugin or maintain independent site models, clocks and dashboards for each backend.

## Read first and preserve work

Read root AGENTS.md, `docs/ai/AI_CONTEXT.md`, `docs/ai/SINGLE_ZONE_SPAWN_LAB.md`, `docs/ai/PHASE1_COMPARISON_REPORT.md`, `docs/SIM_BACKENDS.md`, `docs/COSIM_CONTRACT.md`, `docs/SAFETY_CLASSES.md`, `docs/SCOPE.md`, `generated/obc/MANIFEST.json` and the current qualification evidence in the SDK receipt:

- [`boptest-sdk/docs/SINGLE_ZONE_QUALIFICATION.md`](https://github.com/normalframework/boptest-sdk/blob/0f799b6/docs/SINGLE_ZONE_QUALIFICATION.md).
- The model sources and build recipes are under [`boptest-sdk/examples/single-zone-spawn/`](https://github.com/normalframework/boptest-sdk/tree/0f799b6/examples/single-zone-spawn).

Current source locations and revisions (December 3, 2026):

- `nf-hvac-functional-test`: this NF application repository; PR #57 is merged at `d09af27b8e8f5bd579a57cda262dcf145ec7d5df`.
- `normalframework/boptest-sdk`: SDK source repository; PR #3 implementation is pushed at `0f799b6` and remains unmerged while UI visualization follow-up continues.
- The coupled model variants live in SDK `examples/single-zone-spawn/`; the current run summary is SDK `docs/SINGLE_ZONE_QUALIFICATION.md`.
- Preserve the standalone alfalfa source, model assets, licenses, and all dirty/untracked work until the explicit X/Y/Z retirement gates pass.

Inspect current files/hashes and reconcile newer changes before patching. Retained earlier NF status ticks and benchmark scores are historical; do not call them fresh tests or complete NF transport/dashboard acceptance. Re-run only the checks needed for current changes and acceptance.

The user now authorizes scoped commits, pushes, PR creation/update, review fixes, normal merges and closure of superseded migration PRs in the NF application and NF BOPTEST SDK repositories. The user also authorizes the gated final phase-out and archival of the standalone alfalfa application. This supersedes earlier instructions withholding those actions for this migration. Inspect remote identities, branch rules and existing work first. Never bypass required checks/reviews or force-push shared branches. Image publication is limited to migration artifacts in an existing authorized NF registry if needed; do not publish secrets, licensed binaries without redistribution rights or private model data. No production deployment, remote BPS changes or field/BACnet writes. Real NF integration tests may write only to a deliberately disposable local simulation instance with freshly verified isolation and simulation-only inventory. If isolation is unavailable, continue safe core/API/UI work and report that gate blocked. Never treat a saved PASS JSON as authority for current writes.

## Architecture and repository decision

1. Keep NF hooks, semantic binding/policy, graph/job workflow UI, existing dashboard components and real NF integration tests in `nf-hvac-functional-test`.
2. Keep pinned upstream BOPTEST-Service, thin NF transport/binding integration, model build recipes, manifests and examples in `normalframework/boptest-sdk`. Reuse upstream session selection, queues, workers, results and stop. Do not fork the physics runtime or add a replacement session API.
3. Promote the single-zone source/build/tests/known warnings as a standard custom BOPTEST testcase. Run it through upstream TestCase/worker/service, replacing the lab singleton UI server. No third simulator product or absolute Codex scratch dependency.
4. Use upstream BOPTEST FMU workers, including Modelica/Buildings plus Spawn/EnergyPlus where appropriate. Keep native alfalfa compatibility temporarily for required unmigrated use cases; replace required capabilities with qualified cases/tooling before retirement. Do not copy the entire native application or rename it a unified BOPTEST server. Any enduring native exception requires an explicit documented need.
5. Offer one local deployment/runbook and NF-facing configuration around upstream BOPTEST containers. Keep reviewed job graph/artifact metadata in simple files/SQLite initially. Do not introduce a graph database, new queue or duplicate simulation server merely to draw a graph.

## Stage 0: repair the reproduced trust defects first

Before implementation, inventory active migration branches/PRs and upstream releases. Stage 6's release verification and pinning are early prerequisites, even though its integration/merge gate occurs later. Track phases in one migration scorecard with owners, evidence and remaining blockers.

These are fresh isolated probe results in the unified audit. Add meaningful regressions and correct the production paths, not just documentation:

- `sim-device/boptest/step_boptest.js` spreads old values and skips missing observations. A mapped missing sensor retained 99, an unmapped sensor retained 88, and the bridge advanced its clock/engine label. Preserve missing/stale status and original source time; do not republish an old numeric sample as fresh physics. Do not propagate a global BOPTEST label to unsupported points.
- `office_map_simple_air.json` maps one AHU and only five boxes into the larger office catalog. Replace this implicit model mixture with a model-specific graph/catalog or explicit unsupported coverage. A generic benchmark is not the site building. No duplicated aliases to claim extra physical zones.
- A requested 9,999 Pa command was rejected by range validation, but the catch retained a previous 120 Pa hold while present value still said 9,999 Pa. Expose requested/accepted/applied/rejected separately and implement an explicit fault/release policy. Do not silently retain a hold and continue as if the new command applied.
- Restart uses URL/model ID but not graph/config/FMU hashes or verified server cadence. It writes state twice non-atomically and reconstructs raw fan-power values from a Boolean threshold. Store original observations or explicitly derived state; add immutable identity checks, atomic state and single-owner coordination.
- The physics scorer returns exit 0 for zero steps and zero physical samples. Require meaningful coverage and predeclared physical acceptance criteria. Echo equality is only command acknowledgement. No samples is NOT RUN/INCONCLUSIVE/UNSUPPORTED, never PASS.
- The 1x scorer currently passes status counts/engine label/writes without requiring actual physical freshness, release, fault/recovery, rendered UI or correct consecutive plant timing. Strengthen the evidence chain and require fresh isolation. Remove fixed container/point names from generic tooling. Do not claim a new station pass from the retained 33 ticks.
- Fix `step_s` versus `step_seconds` label drift and validate actual cadence across all layers.
- Keep SAT replay/self-consistency separate from a true independent source reference. Locating an OCE binary or comparing generated JS with itself is not independent execution.

## Stage 1: a versioned project graph as the common model

Start from the existing NF Haystack/Open-FDD bindings and graph-derived UI. Audit `static/model-source.js`, `static/rdf-source.js`, the vendor graph model, `hooks/lib/core/model/`, scope and both backend schemas. Hook-side RDF import is intentionally disabled; do not re-enable an unsafe ad hoc Turtle parser to claim graph support. Implement an audited validated graph-import/compile path, or canonical validated data with a deterministic RDF projection, before making it a command source.

Represent stable project/site/space/zone/equipment/component/point/controller/model identities and typed edges. Separate:

- Containment/scope ancestry from physical `feeds`, return/supply flow and plant connections. Hydronic/air loops can be cyclic; containment/scope must not acquire ambiguous cycles.
- Physical equipment from assigned controller, controller parameters and native baseline controller.
- Semantic point identity/quantity/canonical unit from NF UUID/BACnet address/FMU port/IDF object binding.
- Structural graph from time-series observations, command leases and runtime state.
- A generic benchmark graph from a specific job graph; any partial alignment must remain explicit.

Reuse established relationship semantics (`hasPoint`, `hasPart`, `feeds`, controller ownership; Haystack equipment/site references), map them consistently to existing 223-style displays and Open-FDD roles, and avoid an unreviewed parallel vocabulary. Pin the adopted schema/version. Validate referential integrity, units, capability requirements, uniqueness, commandability and topology constraints. Prove graph->binding->UI round trips with stable IDs and no equipment-name heuristics.

Job creation must accept incomplete engineering records: geometry/zone sizes, weather, envelope, occupancy/loads, intended HVAC topology, capacity/efficiency/curve assumptions and high-level sequences. Every parameter has value/unit/source plus documented/measured/derived/assumed/unknown status. Unknown does not mean zero; autosizing is an explicit operation with retained diagnostics. Do not infer a chiller plant from a generic office name or silently replace gas/DX equipment with chilled water.

Offer reusable equipment/system/control templates. A second job changes graph/configuration, not hook/controller code. Keep graphical editing, capability/readiness checks, import/diff/review and an engineering assumptions list in the NF workflow. The first release should support a simple single-zone case and a configured VAV/terminal graph; plant templates can follow accepted capabilities rather than a large untested template catalog.

Version graph, parameter set, bindings and generated artifacts immutably. Record source graph revision/hash in each model/controller build and run. Discovered field tags/addresses are reconciled with reviewed project IDs; do not silently remap an active command target after a tag or graph edit.

## Stage 2: upstream BOPTEST sessions and one controller clock owner

Use the upstream BOPTEST REST API directly for testcase selection, initialization/warmup, step configuration, input/measurement discovery, advance, results/KPIs and stop. Reuse the existing direct NF adapter and SDK bridge. Add a versioned NF graph/binding/evidence schema around those calls; this is metadata and client integration, not a second HTTP session service. Prefer upstream fixes with regressions for actual upstream defects.

Each NF run record binds upstream testid to project/graph/config/model/FMU/controller identities, effective parameters, actual backend/solver/library versions, weather/calendar, control interval and mode. Each observation includes stable point/equipment/role, quantity, unit, nullable value, model time, acquisition wall time, sequence, source kind/reference, quality and freshness. Do not claim a caller-supplied hash was verified against a deployed FMU unless artifact verification actually occurred. Distinguish input echoes, derived values, physical state, design values and measured telemetry.

Each command records requested target/value/unit, ownership/priority, accepted/rejected status and reason, application acknowledgement and observations after application. Required range incompatibility fails qualification; an explicit benchmark intersection may be used only with its policy and requested/applied limits shown.

Use one NF controller-clock owner per upstream testid, through the existing adapter/lock:

`snapshot at t -> controller tick at t -> policy/capability validation -> apply acknowledgement -> one advance -> snapshot at t+dt -> evidence/UI`.

Retain adapter sequence/time checks, NF command ownership, cancellation, cleanup and fail-closed handling of ambiguous advances. Do not claim exactly-once semantics or blindly retry uncertain advances. Use upstream worker isolation, queue/backpressure and cleanup where provided; configure CPU/memory and preserve diagnostics. Test actual reset/warmup/restart behavior rather than introducing another lifecycle registry. Field orchestration extensions require a demonstrated gap and a separate reviewed design.

Modes share the contract and dashboard schema but keep separate sessions/state:

- Office accelerated/manual step: virtual time controls every relevant hook timer, watchdog, request generator and state transition. A 60-second control interval can execute faster than wall time. Do not speed the plant underneath a wall-clock hook and call it equivalent.
- Office real-time qualification: run the actual NF scheduler/transport at 1x with fresh measurements, missed-tick/latency reporting and complete release/recovery evidence.
- Replay: preserve recorded source times and never relabel a historical trace live.
- Field shadow: consume actual telemetry and actual actuator commands at wall time; publish separate model estimates and residuals. No field commands from simulation actions.
- Field control: future separately approved commissioning path through existing NF gates, not an automatic mode enabled by this task.

Distinguish control interval, BOPTEST internal FMI substeps, EnergyPlus zone/system timesteps, solver events, polling and display refresh. The seed case's annual advances are hourly, BOPTEST internally uses 30-second FMI intervals, and EnergyPlus uses 60-second zone intervals. Never present resampled output as proof of an underlying minute simulation.

## Stage 3: leverage the coupled seed case correctly

Import and reproduce the existing single-zone artifacts. The small coupled build succeeded with OpenModelica 1.27.1/MSL 4.0.0/Buildings 9.1.1/Spawn 0.4.3. Old JModelica fails the required newer syntax; old runtime libc fails the newer compiled binary. Preserve the proven modern runtime approach and pinned stack. Do not upgrade/relabel the IDF or a single component independently and assume compatibility.

Retain known diagnostic status: the coupled annual run emits saturation-pressure/wet-bulb psychrometric warnings, including an intermediate extreme temperature. Finite hourly zone temperatures do not prove these warnings harmless. Investigate, retain raw outputs and quarantine engineering claims until resolved or explicitly assessed. Do not suppress warnings or alter saved output to manufacture a pass. Its native RTU reference has a different HVAC model and cannot establish savings.

The seed currently exposes thermostat setpoints, while internal Modelica G36 zone loops still drive ideal HVAC. Before claiming an external NF generated-JS loop controls that plant:

1. Add explicit bounded normalized heating/cooling command override ports at the controller-to-HVAC boundary, with activation, echo, physical response and release tests.
2. Provide mutually exclusive internal-reference and external-NF-controller modes; prevent two supervisors fighting at the same control layer. Preserve internal equipment/local controls below the overridden level where appropriate.
3. Independently execute the exact CDL source and compare generated JS on identical input/time traces, including event boundaries. Fix the translator/wrapper at its source and regenerate manifests; never hand-edit generated JS.
4. Then run separate fresh, equivalent closed-loop sessions for internal CDL reference, OBC-generated JS and the hand-ported JS where applicable. Different controller-induced plant trajectories are not identical-input conformance tests.

Do not claim the seed's G36 zone subsequence and ideal sensible coils/fixed fan are a full RTU, full VAV, equipment performance-curve model or calibrated twin. Expand physical fidelity through declared graph templates only when required tests and available building records support it.

## Stage 4: one complete NF graph/dashboard vertical slice

Use upstream BOPTEST through the thin SDK/NF adapter to drive the actual NF hook path on a dedicated isolated test instance. The same dashboard components must work against virtual observations and field-shadow observations with distinct namespaces/quality. Preserve CSP-safe proxying and existing NF authentication/authorization patterns; do not put credentials or raw worker control URLs in browser code.

Required visible chain:

`graph equipment/roles -> versioned controller -> actual NF hook and policy -> thin NF adapter -> upstream BOPTEST worker -> fresh point observation -> same graph node and dashboard`.

The dashboard shows job/model/controller revision, mode, physical coverage, unsupported points/commands, virtual and wall time, cadence, active holds, rejected commands, source quality, sensor/prediction residuals and engineering verdicts. Show modelled/measured/design/illustrative curves as distinct sources. A graph card, engine badge, echo or successful HTTP request alone cannot stand in for physical response.

Capture real rendered UI and correlate it with sequence IDs/raw traces. Demonstrate another topology without controller or dashboard source edits. Include actual dropout, rejected command, timeout/ambiguous advance, restart, release and recovery tests. No stale display during an advancing model; unsupported catalog items must be absent or visibly unsupported, not filled from an unrelated teaching plant.

## Stage 5: site-model and future shadow-twin roadmap

After the small path is accepted, generate/prepare the configured site model from reviewed records and reusable templates. Preserve native assets and compare matched geometry, loads, schedules, weather, controller settings and meter boundaries. Use both cooling and heating periods and meaningful excitation. Keep generic benchmark results, configured site presets and field-calibrated models separate.

For eventual calibration, distinguish state estimation from parameter fitting. Persist parameter bounds, data windows, input/command history, graph/model revision, fit objective, identifiability, held-out validation and uncertainty. Do not fit several unidentifiable equipment parameters from one zone temperature, extrapolate outside calibrated operation, validate against the model's own gap fills or silently alter a deployed model. Review and promote candidate revisions with rollback.

Measured telemetry stays immutable. Estimates fill a separate series with provenance and uncertainty or `not quantified`. Curves distinguish manufacturer/design coefficients, assumed examples, fitted model predictions and measured operating points. Track missing sensors and calibration coverage. Field commissioning must explicitly reconcile scaling, units, polarity, stages, limits, sensor latency, interlocks, overrides and safeties; do not promise '90% commissioned' from office success.

Inventory every standalone alfalfa consumer, model-generation path, export/native annual use case, control capability and diagnostic/recovery behavior. Migrate required functionality into the unified service or document an explicit user-approved scope removal; do not declare an unsupported function unnecessary just to pass retirement. Keep the baseline usable through comparison, then execute Stage 7. Retiring the standalone application does not mean removing EnergyPlus from the coupled stack or discarding model assets.

## Stage 6: current upstream release, reproducible pins and merged delivery

### Verify and upgrade the upstream BOPTEST dependency

Verified December 1, 2026: GitHub's upstream latest-release endpoint reports **v0.9.0**, released November 18, 2025, at commit **9b1610bf7a108826bb3d22c72bffd2d71d7bb0a9**. Sources: https://api.github.com/repos/ibpsa/project1-boptest/releases/latest and https://github.com/ibpsa/project1-boptest/releases/tag/v0.9.0 . This is the latest published release, not a claim that upstream master has no newer development work. The release notes call it a development version; report that designation honestly.

1. Recheck official release metadata at execution time, including prerelease/draft status, release date, release notes and the tag's resolved full commit SHA. If a newer published release exists, target that release, examine breaking changes and qualify it. Do not silently substitute master, an unreleased feature branch, a floating `latest` image or an older compatible release.
2. Upgrade the NF SDK's actual upstream submodule/vendor reference, service API/worker/BACnet integration and dependency manifests to that verified release. If already at the correct commit, verify and retain it rather than manufacture a version bump. Carry necessary NF integration fixes as reviewable patches with tests; avoid an untracked upstream fork.
3. Pin upstream source SHA, image digests, direct dependencies and the tested Modelica/compiler/Buildings/Spawn/EnergyPlus/FMI stack in committed lock/manifests/build recipes. Upgrading BOPTEST does not authorize independently upgrading Spawn's embedded EnergyPlus or relabeling an incompatible IDF. Keep separately qualified worker/build stacks explicit where needed.
4. Test API envelopes, session lifecycle, minute stepping, on-command/accelerated BACnet support, result storage and retrieval, startup/health, command/release and failure behavior against the actual chosen release. Rebuild required FMUs reproducibly or retain known artifacts with hashes and compatible runtimes; verify capabilities rather than assuming all released cases expose every actuator.
5. Demonstrate the documented clean install from a fresh checkout using only committed files and declared downloads/artifacts. No `%TEMP%`, Codex output paths, uncommitted local fixes or standalone alfalfa checkout may be required. Record runtime versions and fresh test evidence in the release manifest.

### Commit, push, review and merge in dependency order

1. Confirm the canonical `normalframework/boptest-sdk` and NF application remotes, permissions and branch rules. Materialize the SDK Git checkout without losing its preserved dirty candidate files. Inventory open PRs/branches in both repos; classify migration-related work, dependencies and unrelated work before changing anything.
2. Use focused commits and coherent PRs. Merge the SDK/upstream-pin/unified-service changes first after required CI and actual independent review; then pin the resulting immutable SDK commit or release in NF and merge its integration/context/dashboard changes. Update cross-repo links and current descriptions as scope changes. No self-review presented as independent approval, administrative bypass, disabled required checks or dummy tests.
3. Rerun fresh acceptance against the exact candidate commits and immutable artifacts. After merge, run a clean-checkout smoke/integration test against the resulting default-branch commits and pins. A pre-merge pass against different code is not post-merge acceptance. Include release/candidate SHA and manifest hash in every report.
4. Resolve conflicts and review requests; push fixes and continue through normal merge. Repository policy may require a human reviewer: finish the reviewable PR and all independent work, then report the specific outstanding approval. Never claim merged when still awaiting approval.
5. Finish with **zero stale/superseded PRs for this migration** in both NF repos. Merge needed work or close superseded PRs with links to the replacement and preserved commits. Do not close unrelated or still-needed active PRs, delete unmerged unique work, or use a blanket bulk-close. Recheck open PRs through the GitHub API/CLI and include the remaining list with reasons. Remove obsolete migration branches only after work is merged/preserved and no dependent PR requires them.

## Stage 7: official alfalfa application retirement and archive

Retirement is a required final deliverable. Keep it last: the unified SDK and NF integration must already be pushed and merged, and their exact merged revisions must pass the following **X/Y/Z gates**. An urgent deadline does not turn a failed or skipped gate into PASS.

**X — Functional replacement and trustworthy evidence**

- All Stage 0 defects have meaningful passing regressions, including zero-sample rejection, per-point freshness and rejected-command truth.
- The single-zone coupled case and a second graph-defined VAV/terminal topology run without controller/dashboard source edits. The configured site model is identified separately from generic benchmarks; any site-dependent alfalfa consumer has an accepted migration path tested with its actual required capabilities.
- Actual generated CDL-to-JS NF hooks command physics with exclusive control ownership; independent source conformance is measured. At least 120 accelerated 60-second control steps, restart/persistence, rejected-command, fault/recovery and release cases pass. At least 30 consecutive valid intervals on the actual isolated NF path and actual rendered dashboard evidence pass.
- Matched native/coupled comparisons retain explicit input/model/meter differences and predeclared tolerances. Annual energy and minute control results have raw evidence and reviewed diagnostics. Unresolved psychrometric/nonconvergence warnings block affected engineering acceptance; do not erase them or use unmatched energy totals as a parity test.

**Y — Complete standalone-dependency removal and clean deployment**

- Publish a consumer/capability migration matrix: old consumer/function, new endpoint/component/artifact, required support, acceptance evidence and disposition. No required consumer, model asset, generator/export function or operational recovery path is silently dropped. Any scope removal requires explicit user acceptance and cannot be inferred from lack of a test.
- Transfer needed models, weather references, parameter provenance, generators, tests and licenses into their maintained destinations with source history/provenance or archive references. No secrets, station data or large generated build trees enter Git.
- With the standalone alfalfa server stopped, perform a fresh unified deployment and the required tests from clean checkouts. Ensure neither NF nor SDK needs its process, URL, mounted checkout, imports, artifacts only stored there or hidden fallback. A native engine worker inside the unified deployment is allowed only as a declared supported SDK component.
- Search source, Compose/env examples, CI, startup tasks and current documentation for old runtime dependency paths/ports/URLs. Remove or migrate them; retain clearly labeled historical provenance/rollback references. Verify session stop, override release and rollback in disposable simulation environments.

**Z — Merged, recoverable and officially archived**

- SDK and NF PRs are merged with required checks/reviews, exact dependency pins committed, clean post-merge acceptance passed, and no superseded migration PR remains open. Record links, final commit SHAs and artifact digests.
- Capture a complete recoverable alfalfa archive: all branches/tags plus an offline Git bundle or equivalent, dirty/untracked source needed for recovery, model manifests, license/provenance and a tested restore procedure. Inspect for credentials/private data; store sensitive configuration separately without publishing it. Test bundle integrity and restoration into a disposable folder. Keep original source until archive verification is complete; do not recursively delete it.
- Add a final deprecation/migration notice in the alfalfa README and relevant documentation, pointing to the merged NF SDK and replacement runbook. Commit/push that notice through its repository's normal permitted workflow while the repo remains writable. Resolve or close only superseded alfalfa migration PRs with replacement links; preserve unresolved unique work in the archive and report unrelated work.
- Stop/disable only identified local standalone alfalfa simulation services/startup entries after fresh replacement tests and verified no unrelated consumers. Do not touch the BPS `.16` machine or field deployments. Record what was stopped and how to restore it.
- Verify the alfalfa GitHub remote and that archiving it affects only the retired application; if it has unrelated active consumers or unresolved ownership, complete all other work and report that exact archive blocker. When these gates pass and permissions allow, archive that repository through GitHub's supported archive operation, preserving history; do not delete the repository. Retain the verified local/offline archive read-only and label it retired. Do not archive upstream BOPTEST or either active NF repository.
- Re-query GitHub to confirm `archived=true`, merged PR state, default-branch SHAs and zero stale migration PRs. Recheck the unified deployment remains healthy after retirement. Produce a signed-off-by-evidence retirement record, not an invented human approval.

If any X/Y/Z criterion fails, the migration is **NOT COMPLETE** and alfalfa stays unarchived/available as appropriate. Finish all safe independent work, leave precise repros/blockers and the smallest next action; do not silently downgrade retirement to an indefinite future suggestion or mark all phases done. Future field calibration remains a separate roadmap and is not a prerequisite for retiring this office standalone server once its required use cases are replaced.

## Acceptance and deliverables

Deliver actual patches plus a concise ADR, shared contract/schema, graph examples, pinned artifacts/build recipes, reproducible local deployment, model coverage matrix, source/diagnostic provenance and comparison report. Update canonical AI context and reconcile stale status reports with evidence.

Run required repository checks and meaningful adapter/SDK/unit/live opt-in tests for changed paths. Required fresh acceptance includes:

- Every reproduced Stage 0 defect has a regression that failed before and passes after.
- Independent same-time controller comparison, not self-replay, with explicit unsupported/reference gaps.
- Two graph-defined topologies and no controller-source/name-based special cases.
- At least 120 accelerated minute control steps plus multi-cycle and restart/persistence cases; handle the seven-day replay limit honestly until checkpoints are qualified.
- At least 30 consecutive correctly timed real NF/plant intervals on an isolated instance, with valid observations, actual write/physical response, confirmed release and injected fault/recovery. Revalidate isolation immediately before the test; do not run this against the existing station merely because an old JSON says PASS.
- Actual dashboard behavior/quality verified, not just 200 responses or screenshot decoration.
- Annual energy integrated with documented controller cadence and meter boundaries; no sparse power sum or unsupported savings claim. Diagnostic warnings gate engineering acceptance.
- Old native-backend compatibility remains functional until deliberate migration.
- Latest published upstream release verified and immutably pinned; clean SDK/NF builds and post-merge acceptance passed.
- X/Y/Z retirement criteria met, standalone alfalfa application officially archived, required assets preserved and no standalone runtime dependency left.
- All migration work committed/pushed/merged under normal repository rules; zero stale/superseded migration PRs, with verified PR/repository state and links in the final report.

Score separately: graph/build consistency; CDL/generated-JS conformance; hand-port differences; physical response; wrapper persistence/safety; transport/clock timing; actual UI; configured site model; field-twin readiness. Each check is PASS, FAIL, BLOCKED, NOT RUN or UNSUPPORTED with commands, coverage, predeclared criteria and raw evidence. A green unit suite or an empty experiment never implies a qualified twin.
