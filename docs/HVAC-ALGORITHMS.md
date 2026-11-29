# Where the HVAC test algorithms are

For HVAC engineers reading this app in the Normal Framework console (Applications, any hook, the file list next to `tick.js`).
The console lists every file in the app, not only the four registered hooks, so most of what you see is not HVAC logic.
This page says which files are the HVAC test sequences and which you can ignore. Nothing here changes behavior.

## Read these (HVAC test algorithms)

| What | File | What is in it |
| --- | --- | --- |
| Airside plan: what each AHU step writes and which VAV boxes take part | [hooks/lib/plan.js](../hooks/lib/plan.js) | `ahu.baseline`, `ahu.recirc` (OA damper and coil valves closed), `ahu.economizer`, `vav.max_cool`, `recovery`; which points are written, which readings are needed, which steps are skipped and why |
| Waterside plan | [hooks/lib/plan_water.js](../hooks/lib/plan_water.js) | `hw.pump_dp`, `hw.reheat_max`, `hw.boiler_enable`; pump writes and per-box reheat valve strategy |
| VAV max-cool writes | [hooks/lib/vav/execute.js](../hooks/lib/vav/execute.js), `airflow_setpoint.js`, `bas_toggle.js`, `flush_point.js` | One VAV box driven to max cooling airflow, readback and responder count |
| VAV override strategies (per vendor) | [static/ftest-strategies.js](../static/ftest-strategies.js) | `write_airflow_setpoint`, `toggle_boolean`, `set_multistate`, `unsupported` |
| Pass/fail rules, airside | [static/evidence.js](../static/evidence.js) `recircChecks`, `maxCoolChecks` | MAT vs RAT, DAT vs MAT, static vs setpoint, total flow vs fan curve |
| Pass/fail rules, waterside | [static/evidence.js](../static/evidence.js) `waterChecks` | DP vs setpoint, pump speed headroom, flow vs design, delta T, boiler enable |
| Step sequencing and timing | [hooks/lib/machine.js](../hooks/lib/machine.js), [hooks/lib/runner.js](../hooks/lib/runner.js) | State machine (PRECHECK, STEP settle then hold, RELEASING, RECOVERY), writes, verify, release |
| Safety interlocks | [hooks/lib/interlocks.js](../hooks/lib/interlocks.js), [hooks/lib/capability.js](../hooks/lib/capability.js) | Trip limits, priority-array checks, economizer eligibility |
| Limits and defaults (holds, setpoints, SI units) | [hooks/lib/config/defaults.js](../hooks/lib/config/defaults.js), `config/semantic.js` | Step list, hold and settle times, trip limits |
| Which test runs when | [hooks/lib/trigger_run.js](../hooks/lib/trigger_run.js), [static/trigger.js](../static/trigger.js), `rrule.js`, `timetable.js` | Monthly schedule rule and windows |

## NF glue (not HVAC logic)

- `hooks/admin.js`, `hooks/tick.js`, `hooks/trigger.js`, `hooks/sim.js`: the four registered hook entry points. Each is a few lines that call into `hooks/lib/`.
- `hooks/lib/admin.js` (session, start and abort gates, signoff), `runtime.js`, `persist.js`, `ledger.js`, `run_seq.js`, `manifest.js`, `signoff.js`, `status_page.js`, `ulid.js`, `nf/`, `writers/`, `config/` (validation), `model/`, `roles*.js`, `openfdd_roles.js`.

## Simulator (test data, never writes to real equipment)

`hooks/lib/sim*.js`, `hooks/lib/sim_layout_office.json`, `local/sim-site-config.json`, and the `sim-device/` BACnet device. Physics here is a teaching model, not part of the test.

## UI (browser only, safe to skip)

Everything under `static/` except the algorithm files named above: `index.html`, `app.js`, `*-view.js`, `app.css`, `base.css`, `schem-kit.js`, `flow-anim.js`, `graphic*.js`, `oppoint-*.js`, `s223.js`, `roles-223p.js`, `vendor/`, `demo*.json`.

## Not code

`local/` (run state, ledger, run reports written at run time), `hooks-update/*.json` (hook registration), `schema/`, `package*.json`, `vendor/roles/`.

## Why they are mixed in one list

The NF editor shows the whole installed app file tree. `hooks-update/*.json` registers four hooks, each pointing at a file under `hooks/`; everything else is loaded by `require`. The tests, the coverage gate and the deploy manifest all use these paths, so folders are not renamed casually. Grouping the AHU, VAV and waterside files into `hooks/lib/airside/`, `vav/` and `waterside/` folders would make this list self-explanatory in the console, but it moves files and needs a go-ahead first.
