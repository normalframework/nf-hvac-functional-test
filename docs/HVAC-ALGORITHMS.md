# Where the HVAC test algorithms are

For HVAC engineers reading this app in the Normal Framework console (Applications, any hook, the file list next to `tick.js`).
The console lists every file in the app. The HVAC test logic is grouped under **`hooks/lib/apps/functional-test/`**; everything else is NF glue, the simulator or the page.
Moving files did not change any behavior: the same functions run in the same order.

```
hooks/                      the four registered hooks (admin, sim, tick, trigger.js): a few lines each, then call into lib/
hooks/lib/apps/functional-test/             <- the HVAC test algorithms: start here
  airside/                  plan_airside.js
  vav/                      execute.js, airflow_setpoint.js, bas_toggle.js, flush_point.js, strategies.js
  waterside/                plan_water.js, water_roles.js
  checks/                   evidence.js
  sequence/                 machine.js, runner.js, interlocks.js, capability.js
hooks/lib/core/               Normal Framework glue: admin, runtime, persist, ledger, writers/, config/, model/, roles, signoff, trigger_run, sampler, nf client
hooks/lib/sim/              the simulator (test data only, never writes to real equipment)
static/                     the page (browser only), plus the schedule rule files the trigger hook also reads
```

## Read these (HVAC test algorithms)

| What | File | What is in it |
| --- | --- | --- |
| Airside plan: what each AHU step writes and which VAV boxes take part | [hooks/lib/apps/functional-test/airside/plan_airside.js](../hooks/lib/apps/functional-test/airside/plan_airside.js) | `ahu.baseline`, `ahu.recirc` (OA damper and coil valves closed), `ahu.economizer`, `vav.max_cool`, `recovery`; which points are written, which readings are needed, which steps are skipped and why |
| Waterside plan | [hooks/lib/apps/functional-test/waterside/plan_water.js](../hooks/lib/apps/functional-test/waterside/plan_water.js), [water_roles.js](../hooks/lib/core/model/water_roles.js) | `hw.pump_dp`, `hw.reheat_max`, `hw.boiler_enable`; pump writes, per-box reheat valve strategy, the plant roles |
| VAV max-cool writes | [hooks/lib/apps/functional-test/vav/execute.js](../hooks/lib/apps/functional-test/vav/execute.js), `airflow_setpoint.js`, `bas_toggle.js`, `flush_point.js` | One VAV box driven to max cooling airflow, readback and responder count |
| VAV override strategies (per vendor) | [hooks/lib/apps/functional-test/vav/strategies.js](../hooks/lib/apps/functional-test/vav/strategies.js) | `write_airflow_setpoint`, `toggle_boolean`, `set_multistate`, `unsupported` |
| Pass/fail rules, airside | [hooks/lib/core/evidence.js](../hooks/lib/core/evidence.js) `recircChecks`, `maxCoolChecks` | MAT vs RAT, DAT vs MAT, static vs setpoint, total flow vs fan curve |
| Pass/fail rules, waterside | [hooks/lib/core/evidence.js](../hooks/lib/core/evidence.js) `waterChecks` | DP vs setpoint, pump speed headroom, flow vs design, delta T, boiler enable |
| Step sequencing and timing | [hooks/lib/core/sequence/machine.js](../hooks/lib/core/sequence/machine.js), [runner.js](../hooks/lib/core/sequence/runner.js) | State machine (PRECHECK, STEP settle then hold, RELEASING, RECOVERY), writes, verify, release |
| Safety interlocks | [hooks/lib/core/sequence/interlocks.js](../hooks/lib/core/sequence/interlocks.js), [capability.js](../hooks/lib/core/sequence/capability.js) | Trip limits, priority-array checks, economizer eligibility |
| Limits and defaults (holds, setpoints, SI units) | [hooks/lib/core/config/defaults.js](../hooks/lib/core/config/defaults.js), `semantic.js` | Step list, hold and settle times, trip limits (validated config, so it sits with the NF glue) |
| Which test runs when | [hooks/lib/apps/functional-test/trigger_run.js](../hooks/lib/apps/functional-test/trigger_run.js), [static/trigger.js](../static/trigger.js), `rrule.js`, `timetable.js` | Monthly schedule rule and windows (the rule files stay in `static/` because the page edits the same rule) |

## NF glue (not HVAC logic)

`hooks/lib/core/`: `admin.js` (session, start and abort gates), `runtime.js`, `persist.js`, `ledger.js`, `run_seq.js`, `manifest.js`, `signoff.js`, `status_page.js`, `sampler.js`, `trigger_store.js`, `ulid.js`, `units.js`, `roles.js`, `roles_sync.js`, `openfdd_roles.js`, `client.js` and `duration.js` (NF API), and the folders `writers/` (override writes and release), `config/` (site config validation) and `model/` (Haystack and 223P binding).

## Simulator (test data, never writes to real equipment)

`hooks/lib/sim/` (`sim.js`, `sim_office.js`, `sim_opoint.js`, `sim_site_config.js`, `sim_layout_office.json`), `local/sim-site-config.json`, and the `sim-device/` BACnet device. Physics here is a teaching model, not part of the test.

## UI (browser only, safe to skip)

Everything under `static/`: `index.html`, `app.js`, `*-view.js`, `app.css`, `base.css`, `schem-kit.js`, `flow-anim.js`, `graphic*.js`, `oppoint-*.js`, `s223.js`, `roles-223p.js`, `vendor/`, `demo*.json`. `static/ftest.js` and `systems.js` are the page's test catalog and AHU/VAV grouping.

## Two generated files in `static/`

The page can only load scripts from `static/`; the NF static server does not serve `hooks/`. The pass/fail rules and the VAV strategies are needed by both the hooks and the page, so the source is under `hooks/lib/apps/functional-test/` and `static/evidence.js` and `static/ftest-strategies.js` are generated copies (source plus a one-line "generated" header). After editing either source run `npm run sync:browser`; a test fails if a copy is stale. Do not edit the copies.

## Not code

`local/` (run state, ledger, run reports written at run time), `hooks-update/*.json` (hook registration), `schema/`, `package*.json`, `vendor/roles/`.

## Why the four hook files stay in `hooks/`

`hooks-update/*.json` registers each hook with an `entryPoint` (`hooks/tick.js` and so on), and the installed app lists them there. They are small on purpose; everything they call is in the folders above.
