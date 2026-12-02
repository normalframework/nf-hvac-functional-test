# Decisions

Gaps and departures from `docs/DESIGN.md`. The design remains the spec except where a row here says otherwise.

## D1. Test runner

`node:test` and `tsc --noEmit` on JSDoc. One runner for the app. No TypeScript emit.

## D2. Schema and defaults

`schema/site-config.schema.json` is JSON Schema 2020-12, checked with Ajv. The schema describes operator input. Omitted fields take the defaults in `hooks/lib/core/config/defaults.js`. `dry_run` defaults to true. `bacnet_priority` defaults to 8.

## D3. Priorities 1 and 2

Rejected by `checkPriority` and by the schema (integer 3 to 16). There is no override flag.

## D4. Command lease

`keepalive_s` must be less than `command_lease_s`. The lease maximum is 86400 seconds (the command service 24 hour limit). The minimum lease is 30 seconds. `release_backoff_s` must contain at least `release_retries` entries.

## D5. Unimplemented catalog steps

Section 3.4 step ids are valid in the schema. Enabling one fails config validation with `step_not_implemented`. The planner also skips an enabled catalog step with that reason.

## D6. max_concurrent_runs

v0.1 accepts only 1.

## D7. max_reads_per_s

Default 50, used only when logging mode is `period_boost` or `both`. The default mode is `shadow`. Open question 1 is unverified, so period boost stays off.

## D8. Plausible clamps

Air temperatures -50 to 80 degC. Relative humidity and percent commands 0 to 100. Duct static pressure -500 to 5000 Pa. Airflow 0 to 100 m3/s before any tighter cap. These are sanity bounds, not site setpoints.

## D9. Equipment ids

`^[a-z][a-z0-9_]{0,63}$`. `serves` may only list VAV ids in the same config.

## D10. API scopes and minimum version

`app.json` scopes are the open-fdd app scopes. They are not verified against a running NF (open question 3). `minNfVersion` is `3.10.0` because the design says the command lease and zombies arrived in 3.10.x. That floor is not a lab-verified minimum.

## D11. siteConfig option

The app option defaults to an empty string so the app can be installed before a config exists. An empty config does not validate and cannot start a run.

## D12. ftest layer

Indexed components `equipment_id`, `role`, `source_uuid`. No protocol driver. Shadow points are written with the data API.

## D13. Coverage floor

`scripts/check-coverage.js` requires 90 percent line coverage on the config, role, model, and plan modules, and on the safety modules in section 9.5 once those files exist. The coverage run does not pass `--test-coverage-include`; Node 20 rejects that flag. The script expands `tests/*.test.mjs` itself because Node 20 does not expand that glob. Files under test are loaded by the test suite, and a required file with no line data fails the check.

## D14. Forbidden-identifier scan

`.github/forbidden-words.txt` is the denylist and is excluded from the scan. The scanner also rejects private-key blocks and common token prefixes.

## D15. Data-model-driven planning

Owner requirement, applied before any sequencer was written.

The Haystack tag adapter is the primary model input. It reads NF point tags and layers directly. `hooks/lib/apps/functional-test/airside/plan_airside.js` is pure. RDF input does not build a model (D19).

`schema/haystack-role-map.json` is versioned. `mergeMaps` overlays a site file onto the shipped Haystack map.

Writable comes from the `writable` marker. A `cmd` or `sp` tag does not make a point writable by itself. `evaluateWrite` refuses the write when the model marker is absent, even if config sets `writable: true`. When a config binding exists it must also set `writable: true` (operator allow-list). A discovered point with no config binding is allowed when the model marks it writable. `confirmRuntime` then requires a priority array and, when a readback probe is present, a matching readback. Disagreement skips the point; it does not write it.

`air flow sp` plus `writable` maps to `discharge_air_volume_flow_rate_setpoint`, not to `discharge_air_volume_flow_rate_maximum`. The maximum stays the read-only cap from section 5.1. The requirement's example named the maximum role for the writable airflow point; the design table gives that job to the setpoint role. Sites that tag the cap differently edit the JSON map.

`ahu.economizer` is skipped with `economizer_points_missing` unless `outdoor_air_intake_damper_position_command` is model-writable. Recirculation still runs from the coil commands when the damper point is absent. The damper is written during recirculation only when the model marks it writable. Weather remains a runtime precondition (`econ_window`), not a planning input.

A VAV box is not special-cased by id. Strategy order is the site policy (`auto`, `auto_per_box`, or one strategy). The model decides which of those strategies each box supports. Boxes past `max_boxes_overridden` are skipped with `over_box_limit` after sorting ids, so the cut is stable and not a per-box rule.

Interlocks whose input points are unbound are omitted from the plan. Required AHU sensor roles (`requirement: yes`) still fail config validation when an AHU equipment entry lists points and omits one. Write roles are not required at config validation time; a missing write role becomes a skipped step.

## D18. Haystack role matching

Matching is longest tag set, then a hard rule: a `cmd` marker keeps only roles that list `cmd`. An equal-length tie assigns no role and is reported on the model `ambiguous` list. Setpoint roles forbid `max` and `min`. The shipped map uses Haystack 4 tokens (`cool`, `heat`, `freezeStat`, `ductStatic`, damper tags without `air`). `class` and comma-separated `markers` are tag sources. Role ids stay in `hooks/lib/core/roles.js` and `schema/haystack-role-map.json`.

## D19. RDF input is refused in the hooks

`hooks/lib/core/model/rdf.js` no longer splits Turtle. `loadRdfModel`, `parseTtl`, and `loadRdfMap` throw `RdfInputDisabledError`. `schema/rdf-role-map.json` is removed so local-name types cannot bind a role. `matchRoleIri` matches the full IRI and returns null on zero or several roles. `schema/shared-role-file.pin.json` records Oxigraph 0.5.13, the 223P ontology sha256, and a null role-file hash. `checkVendoredRoleFile` fails when a vendored file's sha256 differs from that pin.

Superseded in part by D29: the hooks will not get an RDF planner. Oxigraph 0.5.13 is vendored for the page's graphic only. The shared Turtle role file, a persistent graph, SPARQL over a stored model and SHACL validation of models belong to the Open-FDD NF app, not this repo. The original RDF alignment plan was removed in the monorepo cleanup; git history keeps it.

Update: Oxigraph 0.5.13 is now vendored at `static/vendor/oxigraph/` (the same files as the Open-FDD NF app), used by the page's functional test graphic only (D25, D26). The hooks still refuse Turtle; the test plan is still built from the site config and Haystack tags.

## D16. Assumed NF routes

Superseded by D28: point query, point write and AddData are `POST /api/v1/point/query`, `/api/v1/point/points` and `/api/v1/points/data`; `/api/v1/point/upsert`, `/api/v1/data` and `/api/v2/bacnet/*` do not exist on NF 3.10. Command routes follow the command service under `/api/v2/command`. `cancel_on_conflict` fails the new write and leaves the existing command running. The fake listens on `127.0.0.1` only and is not part of the installed app.

## D17. Release verification

A corrupt JSONL line is skipped wherever it sits, so one bad line cannot hide earlier overrides. After `CancelCommand`, a slot that is still occupied is relinquished with a NULL write at the same priority. That covers a zombie the command service did not clear. Other slots are not written. A `failed` ledger result removes that override; an `intent` with no result is treated as possibly written and is released.

## D21. Role names come from the vendored Open-FDD vocabulary

`vendor/roles/openfdd-roles.json` is `roles/openfdd-roles.json` from the Open-FDD release tag `v5.0.22` (commit `634b2dc648f1fecfb53aeff19567e8eb0a146a76`; vocabulary `1.1.0-draft.1`, file field `openfdd_release` `5.0.22`, status `draft`), byte for byte. `schema/openfdd-roles.pin.json` records `pinned_to_tag: true`, `upstream.ref` `v5.0.22`, `upstream.commit`, `openfdd_release`, and sha256 `c36ff0ed62b4c31401f509ff7fd7dc1fc626ec783ea3717d694ea37fdc89b7cc`. `assertPinReady` refuses a pin that is not a `vN.N.N` tag plus a 40-character commit. CI (`npm run roles:sync`) fetches the file at the tag and at the commit; both must hash to the pin, equal the vendored bytes, and carry the same version, release and role names, so a moved tag or a hand edit fails. The only content change from the earlier commit pin is that `supply_fan_operating_status` also forbids a `chiller` parent; it reaches the graphic binder through `static/roles-223p.js`. To adopt a later release, copy the tagged file, update every pin field from it, run `npm run build:roles` and `npm run roles:sync`. `hooks/lib/core/roles.js` keeps only the entries whose consumer is `nf-hvac-functional-test`. The id is the 223P role name. Haystack markers, including custom markers, are the binding and are read from that file. Wire units are the QUDT tokens (`DEG_C`, `PA`, `PERCENT` on a 0 to 100 scale, `PERCENT_RH`, `L-PER-SEC`). They are not fractions. Older names in the file's `aliases` still resolve.

The RDF pin in `schema/shared-role-file.pin.json` is unchanged and stays `not_vendored`. This JSON vocabulary does not turn the RDF adapter back on (D29).

## D20. Command-service BACnet priority

NF documents `BACNET_PRIORITY` as the command process environment variable (default 12) and exposes platform environment variables at `GET /api/v1/platform/env`. A live `nf_command` run reads `name=BACNET_PRIORITY` before the first command. An integer that differs from `write.bacnet_priority` fails the run with `priority_mismatch` and creates no command. A 404 or an empty variable list means that NF build did not expose the setting. The app does not assume 12 in that case. Per-write `priority` on `/api/v2/command/write` is still sent. It is not a substitute for the process-wide value, because the command service uses one priority for the process.

## D22. The hook builds the plan from the site config

`hooks/tick.js` and `hooks/admin.js` install a factory when a test has not injected one. The factory reads the `siteConfig` option, validates it, and builds the model from the configured point uuids. A binding that uses `query` is resolved with `equip_ref` (and optional markers). An empty query is refused. Discover uses the same rule. The runner is paced, and `vav_index`, `next_retry_at`, and `last_extend_at` are stored in the state file so a new process continues the same batch. `NF_BASE_URL` or the `nfBaseUrl` option selects the on-box API. The default is `http://127.0.0.1:8080`. `dry_run` still defaults to true.

## D23. Scheduled trigger cadence and timezone

The trigger hook runs on a fixed one-minute NF schedule and evaluates the stored rule itself in the rule's timezone (`static/rrule.js`, shared with the page). Binding the hook directly to a user RRULE would depend on NF's `DTSTART;TZID=` handling, which is not verified; a UTC `DTSTART` with `BYHOUR` would drift an hour at each daylight saving change. The page still shows the equivalent NF RRULE for reference. An occurrence is due for 10 minutes after its time and is handled once (`last_occurrence`). The trigger only queues `pending_start`; the tick hook starts the run through the same path as a manual start, so release behaviour is unchanged.

## D24. Page state view

`hooks/lib/core/sequence/machine.js` is unchanged. The page maps its phases to operator states (`static/stateview.js`): IDLE or SCHEDULED (trigger on), PRECHECK, OVERRIDE (step written but not confirmed), SETTLE, CAPTURE, RELEASE (RELEASING and RECOVERY), REPORT (COMPLETE, ABORTED, FAILED), and NEEDS_ATTENTION off the path. Countdowns come from `step_started_at`, `hold_ms`, `settle_ms` and `max_total_ms` in the admin `status` answer. The admin hook reads the tick hook's state file, because the two hooks run as separate processes.

## Open questions

Section 11 is still open. Nothing in it was verified against a running NF. `period_boost` stays off.

## D25. Functional test graphic: 223P model derived from NF tags, sim and playback in the browser

The graphic tab builds everything from a 223P model: AHUs (`s223:AirHandlingUnit`), their parts in air-path order (walked over connection points, connections and `Fluid-Air` media), the terminals each one serves and the spaces those feed. `static/s223.js` walks the graph and matches every property to an Open-FDD role by the role's 223P pattern (`static/roles-223p.js`, generated from the vendored roles file; patterns without a scope win, then the most specific, a tie stays unbound). The model itself is derived from NF tags (`static/tags-223p.js`): points bind to roles by the roles file's normative `haystack.binding_rules` (`static/haystack-bind.js`: classes, markers or alt sets, custom markers, forbid, one function marker, parent `equip_markers`/`equip_forbid`, strict superset, `binding_scope` own), then each bound point is emitted as the 223P property its role's pattern names, on the part and connection point the pattern names. Parts are ordered by 223P class and role (intake dampers, mixing, filter, preheat, cooling, heating, supply fan); valves attach to the coil of their duty. A test checks the round trip: the role a tag set binds is the role its 223P pattern matches, for every point of the demo site. A second test checks the binder reproduces all 77 own-scope roles of the roles file from their own tag sets (parity recipe step 4). Open-FDD's nf-app has no tag-to-223P code at release/5.0.22 (its graph is Haystack plus Brick refs), so this derivation is ours; the roles file and the Turtle builder are shared.

`static/graphic.js` is a deterministic sim (closed-form fan and duct: P = P0·s²/(1 + a·K²), Qi = ki·c(pos)·√P; mixing; coil ΔT; first-order lags) and a stroke-test driver: per terminal with a damper command and feedback, 0/100/50 % with tolerance, timeout and capture; precheck (fan proven, duct static), a static-pressure interlock, operator abort and run timeout; every override is released on every way out and the release is verified. The diagnosis is a rule table: feedback short and airflow matching it is actuator binding, feedback right and airflow wrong is a slipped linkage, airflow right and feedback wrong is feedback scaling. The sim never calls NF (`nf_writes: 0`). The scene (`static/graphic-scene.js`, three.js r170 vendored like Oxigraph, loaded only when the tab opens) draws only what `NfftGraphic.layout` returns.

## D26. Co-existence with Open-FDD

NF tags are the source of truth. When the Open-FDD app answers, the graphic reads Open-FDD's graph through its read-only `rdf` hook (`POST /api/v1/apps/open-fdd/hooks/rdf`, paged with its `snapshot`) and builds no second graph from records. When it does not (404, error, no answer within 5 s, or an answer shape this page does not know), the page builds the same Turtle from NF point records with a vendored, unmodified copy of Open-FDD's `static/model.js` (`modelToTurtle`, `nfBase: ''`, exactly as Open-FDD's hook calls it) and Open-FDD's pager. The snapshot in both cases is the sha256 of that Turtle, which is what Open-FDD reports, so switching source never rebuilds the model and a rebuild happens only when tags change. The check repeats every 5 minutes while the tab is open, and the first page alone answers an unchanged snapshot, so Open-FDD sees at most one short `rdf` run per 5 minutes per open tab. Open-FDD's 5.0.22 nf-app has no persistent graph or SPARQL server: its `rdf` and `sparql` hooks build the graph per run, so the `rdf` hook is the cheapest read. No SPARQL is run against it and nothing is written to it. The tests run this client against Open-FDD's real `rdf` hook code (`tests/fixtures/open-fdd/`, test-only) on a fake NF: alone, alongside, Open-FDD removed and reinstalled mid-session, hung, and upgraded to an unknown answer.


## D27. Optional bench simulator is off until a confirm phrase

The `sim` hook exists so a bench station can show the functional test graphic on fake AHU / VAV / reheat data. It defaults to a no-op. Creating local objects requires `enableSimulator` and the exact phrase `CREATE_LOCAL_SIM`. Creates go through `POST /api/v1/bacnet/local` with no uuid, instance numbers start at 8000 and skip anything already in use, and an instance whose name this hook did not choose is never overwritten. The hook does not arm the trigger and does not write to Open-FDD or to real BACnet devices.

## D28. Real NF routes, from recordings

`tests/fixtures/nf-real/` holds replies recorded from NF 3.10.11 and the fake follows them. Consequences:

- A priority array is read with `GET /api/v1/bacnet/readproperty` (`PROP_PRIORITY_ARRAY`, `array_index` 4294967295) using the device address in the point's `hpldata` (`deviceAddress.mac`, `portId`, and `property.objectId`). NF has no get-by-uuid route, so the point is found with `structuredQuery.field {property: "uuid"}` on the `default` layer. A point with no routable address, no priority array, an in-band BACnet error or a reply that is not 16 slots reads as unreadable, and every caller already fails closed on unreadable.
- Point lookups and the `equip_ref` binding use `structuredQuery.field`; NF ignores body filters named `uuid`, `uuids` and `equipRef`, and returns no rows without a `pageSize`.
- `bacnet_direct` is disabled. The old `/api/v2/bacnet/write` is not an NF route. `POST /api/v1/bacnet/writeproperty` exists, but its request shape was never exercised, and a direct write has no lease to expire, so it is not wired in. Use `nf_command`.
- The fake still serves `/api/v2/command/clear` (never probed) and the success rows of command read and write (no driver on the recording instance); `MOCK_ONLY_ROUTES` lists them.

## D29. Shared data model: NF Haystack tags plus the Open-FDD roles file; RDF stays in Open-FDD

Open-FDD and this app share one data model on an NF box without sharing an RDF store. The live model is the Haystack tags on NF points. What a tag set means (role id, SI unit, markers, forbids, parent constraints, writable) comes only from the vendored Open-FDD `roles/openfdd-roles.json` (D21). The hooks plan, PRECHECK and write by binding those tags through the file's projection (`hooks/lib/core/model/vocabulary.js`); they never parse Turtle (D19). The graphic reads Open-FDD's read-only `rdf` hook when it answers and otherwise builds the same Turtle from the same NF records with the vendored Open-FDD `modelToTurtle`; the snapshot is the sha256 of that Turtle. That is display and model checking only, never what decides a write.

CI proves it (`tests/shared-model.test.mjs`, `tests/model-source.test.mjs`, `tests/roles-sync.test.mjs`): the vendored file is the tagged bytes; every nfft role's markers, forbids, direction, unit and writable match the file; the plan's PRECHECK reads and recirc/economizer writes are file roles with an nfft consumer and `writable: model`; `ahu.recirc` reads and writes exactly the NF points the file's binding rules give those roles, and skips with no writes when a read is missing or duplicated; the hook tree loads no Turtle parser; the Open-FDD hook's Turtle is byte-identical to the built-in Turtle with the same snapshot; and on the demo site and the ACME 36-VAV sim the hooks and the graphic bind every point to the same role. The only declared exceptions are the waterside roles the file does not have yet (`hooks/lib/core/model/water_roles.js`, each with a `gap`) and the one reheat fallback tag set; a test fails when Open-FDD adds one of those roles, so nfft adopts the file's entry instead of keeping its own.

Hook-side binding uses the file's markers, custom markers, forbids and the equipment type of the role. The graphic's binder also applies the file's `classes`, `alt_markers`, `equip_markers` and `equip_forbid`. The tests show both agree on every point of the shipped sites.

## D30. EnergyPlus co-simulation behind the sim device (2026-11-30)

The BACnet sim device can step its plant through a co-sim service (`NFFT_SIM_ENGINE=cosim`); the JS teaching plant stays the default. `sim-device/eplus/cosim_server.py` runs EnergyPlus in-process (pyenergyplus), holds the clock until each `POST /v1/sessions/{id}/step`, and loads models from bundles built from the layout's `eplus` block; an unknown `model_id` is refused. The first bundle is `acme_office_cz6a` (EnergyPlus 24.2).

- VAV airflow setpoint and purge set the terminal's minimum-flow fraction. It is a floor, not setpoint tracking. Fan speed, VAV damper and heating stage commands are not sent to EnergyPlus. Duct static, fan speed feedback, HW loop DP and pump speed feedback are synthetic and labelled `nfftSimSource: synthetic`.
- The engine is written to `<ahu>.sim-engine` (0 JS, 1 live EnergyPlus, 2 external, 3 fake) and the page names it. Only a session reporting `engine: "energyplus"` and `mode: "live"` counts as EnergyPlus.
- The HTTP contract is alfalfa-energyplus-worker PR #17's with `equipment_id` on every row (`POST .../actuators` with `values`). PR #18's `PUT .../actuators` with `actuators` is a different contract; the two are not integrated.
- Evidence: `tests/eplus-cosim.test.mjs` passes `ahu.recirc`, `vav.max_cool` and `hw.reheat_max` on the fake co-sim in CI and on live EnergyPlus 24.2.0 (manual `eplus-cosim` workflow); `sim-device/eplus/test_eplus_map.py` covers the map and bundle without EnergyPlus. EnergyPlus 26.1 was not run against the 24.2 IDF.

## D31. Truthful co-sim evidence and an explicit service adapter (2026-11-30)

The D30 loop could score values the plant never reported (a stale previous output or a teaching value), counted
`COMPLETE` as a pass, and hard-wired one HTTP shape. Corrected:

- `observe()` gives every sim point a quality; missing or invalid outputs are absent; only `ok` and `derived` are
  scored. The return damper is synthetic (the complement of the OA fraction), not derived.
- The service contract is a validated binding file (`schema/cosim-binding.schema.json`) read by
  `hooks/lib/sim/cosim_adapter.js`. Two contracts: `plugin-cosim/1` (this repo's server) and `cosim-http/1.0`
  (alfalfa-energyplus-worker db9633d). Details and the remaining gaps: `docs/COSIM_CONTRACT.md`.
- The plan takes the downstream capabilities; an unsupported required write makes the step `unsupported`.
- The Runner waits for the plant acknowledgement, holds from it, times out, and writes per-step verdicts and box
  coverage. `COMPLETE` is not a physics pass. A refused or unacknowledged release leaves the run `NEEDS_ATTENTION`.
- The D30 live evidence predates these rules and is not counted until rerun.

## D32. BOPTEST as the closed-loop backend for airside hook tests (2026-12-01, pilot)

The airside hook (engine `cdl`) was run unmodified in a one-minute closed loop against two backends: the EnergyPlus
co-simulation (`cosim-http/1.0`) and BOPTEST v0.9.0 (`multizone_office_complex_air`, `multizone_office_simple_air`).
The initial pilot reported matching duct static pressure setpoints against selected independent CDL reference
segments. The checker selects the last continuous fan-on segment; these matches do not establish full off/on-event
conformance or SAT correctness. A separate 62/83 event-semantics counterexample remains unresolved. Most reported
loop steps were under 0.4 s. Evidence, scope and follow-up: `docs/SIM_BACKENDS.md` and `docs/ai/AI_CONTEXT.md`.

- BOPTEST is the preferred backend for airside hook tests: modelled duct static pressure, damper positions and box
  airflow, and a per-step echo of each override. EnergyPlus stays for the site's own energy model.
- `sim-device/boptest/boptest_backend.js` talks to a local BOPTEST REST service only; a model configuration
  (`schema/sim-backend-model.schema.json`) maps NF roles to the test case. Every request has a timeout; a failed or
  mistimed advance faults the session and is never retried.
- Output limits use an explicit benchmark range intersection. The API can return clamp warnings in successful
  response messages; clients must preserve them. Unsupported required site ranges must fail site qualification.
- The old 1440-sample replay truncation is removed; a seven-day release/latch budget is an interim limitation.
  Real 1x NF/bridge/dashboard acceptance, an independent SAT reference and qualified long-lived checkpoints remain open.

## D33. Controller conformance and physics/dashboard acceptance are separate gates (2026-12-01)

The objective is Modelica CDL -> OBC-generated JS -> actual NF hook -> physics backend -> simulator dashboard,
with future reviewed site-twin use. The hand-ported `js` controller and JS teaching plant are separate components;
neither substitutes for independently validating generated CDL JavaScript or physical behavior.

- A pinned build-only JModelica container now compiles new first-order and upstream BOPTEST SimpleRC FMUs.
  Both ran in the current worker runtime at one-minute intervals; the RC heat-response difference and release
  were checked independently. This closes basic compiler availability, not Buildings/Spawn/site-model compatibility.
- Validate controller implementations on identical time/input traces, including all event cycles, separately
  from fresh matched closed-loop plant runs. Do not repair mismatches by sample shifts or discarded cycles.
- Proceed with generic benchmark actual NF/dashboard acceptance after dedicated simulation isolation is verified;
  do not wait for the full custom site model. Report custom-site acceptance separately and retain the native worker.
- Keep equipment/roles, capabilities, source quality and configuration shared across adapters and dashboards.
  Future estimates remain separate from measured telemetry, with calibration provenance and uncertainty.
- Canonical continuation context and executable handoff: `docs/ai/AI_CONTEXT.md` and `docs/ai/NEXT_AGENT_TASK.md`.
  No field writes, production deployment, worker retirement or generated-code hand edits are authorized.

## D34. UnitDelay sample-latch fix closes TrimAndRespond 62/83 (2026-12-01)

OBC `standard/.../CDL/Discrete/UnitDelay.js` now latches `u_internal` only inside `sampleTrigger`, matching
Buildings `when sampleTrigger then u_internal = u; y = pre(u_internal)`. Inter-sample changes to `u` (TrueDelay
enabling trim between 120 s samples) no longer rewrite the delay memory. Generated TrimAndRespond matches the
pinned OpenModelica/OCE 83-point reseed fixture exactly (`tests/fixtures/cdl/trim_and_respond_omc_compare.csv`).
Vendored via `scripts/vendor-obc.js` from obc `2b5f660` plus that UnitDelay fix. Dymola v11 standalone UnitDelay /
Generic TrimAndRespond reference files in the OBC checkout still need regeneration; do not treat those stale refs
as a reason to revert the OMC-aligned latch. Phase 1 scorecard: `docs/ai/PHASE1_COMPARISON_REPORT.md`.

## D35. BOPTEST engine code 4 and NF 1x isolation gate (2026-12-01)

Simulator engine code **4** means BOPTEST (never EnergyPlus). Dashboard `engineInfo` and psychro `QUALITY.boptest`
label model_state vs input_echo vs derived. Matched accelerated closed-loop BOPTEST runs are accepted as the
controls benchmark path. Actual NF station writes remain **BLOCKED** until `scripts/nf-isolation-probe.mjs` (or
successor) proves a disposable sim-only inventory with no routes to real equipment. Localhost SPA HTML is not proof.
