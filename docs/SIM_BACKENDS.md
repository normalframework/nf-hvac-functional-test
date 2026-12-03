# Simulation backends for the closed-loop hook test

Status: pilot, 2026-12-01. Decision record D32 in `DECISIONS.md`.

Current continuation: [AI context](ai/AI_CONTEXT.md) and [next implementation task](ai/NEXT_AGENT_TASK.md).
The initial pilot below is historical evidence with limited reference coverage. The compiler is now available
for small tested models; custom Buildings/Spawn compatibility and full NF/dashboard acceptance remain open.
Decision D33 separates algorithm conformance, physical response and actual integration acceptance.

## Question

Can a simulation backend drive the airside hook (`hooks/airside.js`, engine `cdl`, the obc-translated
`G36.Generic.TrimAndRespond` and `SetPoints.SupplyTemperature` in `generated/obc`) in a closed loop on one-minute
steps, with the hook's commands applied to the plant, the plant's readings fed back, per-step latency measured, and the
hook's behaviour compared with an independent CDL reference?

Two backends were run against the unmodified hook:

| | EnergyPlus co-simulation | BOPTEST |
|---|---|---|
| Path | `scripts/airside-closed-loop.mjs`, `cosim-http/1.0` (`docs/COSIM_CONTRACT.md`) | `scripts/boptest-closed-loop.mjs`, `sim-device/boptest/boptest_backend.js` |
| Runtime | EnergyPlus 26.1.0 via pyenergyplus, local worker container | BOPTEST v0.9.0 (`9b1610b`), local bench from normalframework/boptest-sdk |
| Model | the repository's single-AHU office bundle | `multizone_office_complex_air` (3 AHUs, 15 VAV boxes); `multizone_office_simple_air` (1 AHU, 5 zones) |
| Duct static pressure | synthetic (derived from airflow) | modelled (`floorN_reaAHU_dp_y`) |
| Supply fan status | derived | derived from fan power above 10 W |
| Damper / airflow feedback | modelled airflow | modelled damper position, airflow and airflow set point per box (complex case) |

The hook runs through its real entry point (`runAirside`) with a stand-in NF client that reads the backend's last
observation and turns `writeInCommand` into held model inputs. Nothing talks to an NF station or a BACnet network.

## Reference check

`scripts/cdl-reference-check.mjs emit` turns a run's stored T&R samples (fan state, pressure requests, per step) into
input rows. Those rows are replayed through an independent CDL interpreter (open-control-engine, `oce-tick replay`,
1 s ticks, zero-order hold) on a CXF of `TrimAndRespond` carrying the hook's own parameters (initial 120 Pa, 25 to
400 Pa, delay 600 s, period 120 s, ignore 2, trim -12 Pa, respond 15 Pa, max response 32 Pa).
`cdl-reference-check.mjs compare` then compares the hook's duct static pressure set point with the reference at every
step (tolerance 0.001 Pa) and also replays the hook's own history to check it is self-consistent.

Not compared: the supply air temperature set point (`SetPoints.SupplyTemperature`); no independent reference was run for
it. It is reported as a model-tracking result only.

## Results (one host: 8-core desktop, Windows, Node 24; BOPTEST worker limited to 2 CPUs)

| Run | Steps | Hook vs CDL reference (duct static) | Command applied by the plant | Notes |
|---|---|---|---|---|
| EnergyPlus, 06:02 to 14:01 | 480 | 480 / 480 exact, pass | 480 writes, 0 rejected; mean SAT command 12.71 °C, mean modelled DAT 12.71 °C | set point exercised 25 to 400 Pa, 59 distinct values, 19 respond steps |
| BOPTEST complex, 00:00 to 08:00 | 480 x 3 AHUs | 178 / 178 exact per AHU, pass | dsp echo equal to command 66 / 534; the rest clamped (below) | fans start 05:02; 906 fan-off releases |
| BOPTEST complex, 05:00 to 17:00, limits narrowed to the model range | 720 x 3 AHUs | 718 / 718 exact per AHU, pass | dsp and SAT echo equal to command 2154 / 2154 each | mean abs(modelled dp - command) 8.3 Pa, mean abs(DAT - SAT command) 0.17 K |
| BOPTEST simple, 05:00 to 17:00, limits narrowed | 720 | 659 / 659 exact, pass | 659 / 659 each | fan starts 06:01; no pressure requests (the case has no damper measurement), so this run shows portability, not trim/respond coverage |

Latency per one-minute step, milliseconds (hook = `runAirside`; plant = one backend step; loop = both):

| Run | hook p50 / p95 / p99 / max | plant p50 / p95 / p99 / max | loop p50 / p95 / p99 / max |
|---|---|---|---|
| EnergyPlus 480 | 24.1 / 32.0 / 42.3 / 151.6 | 23.7 / 38.4 / 53.5 / 84.0 | 49.4 / 65.4 / 87.9 / 177.7 |
| BOPTEST complex 480 | 32.8 / 41.9 / 65.4 / 93.4 | 34.4 / 82.7 / 151.5 / 291.4 | 68.7 / 112.8 / 180.1 / 348.0 |
| BOPTEST complex 720 | 36.9 / 49.0 / 57.3 / 69.5 | 34.0 / 74.4 / 156.5 / 282.1 | 73.4 / 107.8 / 181.3 / 317.3 |
| BOPTEST simple 720 | 20.2 / 29.3 / 35.1 / 64.1 | 14.7 / 51.4 / 89.3 / 1433.5 | 35.8 / 73.5 / 106.4 / 1451.5 |

The largest step (1.45 s, simple case) is the fan start event; every other loop step is under 0.4 s, against a 60 s
step budget. Start-up is the slow part: BOPTEST `initialize` for the
complex case at a mid-July start took 256 s (00:00 start) and 146 s (05:00 start), and 20 s for the simple case, because the model simulates from
the start of the year to the start time; the EnergyPlus worker fast-forwarded 16200 steps before the first hook step.

Findings:

- The complex test case declares `floorN_dpSet_u` with a 50 to 410 Pa range and clamps an override below 50 Pa
  without an error. The hook's site limit was 25 Pa, so 468 of 534 commands in the first run were applied as 50 Pa.
  `boptest-closed-loop.mjs` now narrows each output limit to the range the model declares (`output_limits` in the
  summary records the site, model and used ranges); with that, every command was applied exactly. The T&R set point
  itself (the value compared with the reference) is not affected by the clamp.
- After release in the complex case, the model's own control returns the dp set point to 400 Pa and the SAT set point to 12.88 °C on the
  next step, which shows the overrides were really relinquished (`_activate = 0`). In the simple case the echo after release equals the last held value, so release is not
  observable from the echo there.
- The matched stretches are mostly trim-to-minimum with short respond bursts (BOPTEST) and a full trim/respond
  range (EnergyPlus). They do not exercise the 1440-sample history cap in `trimHistory`: after 24 h of continuous fan
  operation the replay drops its oldest samples and restarts from the initial set point. That was the initial pilot limitation; see the implementation follow-up below.

## Recommendation

Use BOPTEST as the closed-loop hook test backend for airside sequences, and keep the EnergyPlus co-simulation for the
site-specific energy model.

- Both backends drove the unmodified CDL hook on one-minute steps with measured latency well inside the step, and
  both runs matched the CDL reference exactly. Hook correctness does not separate them.
- BOPTEST gives modelled duct static pressure, damper positions and box airflow per zone for three AHUs, so the
  requests the hook counts come from modelled terminal behaviour, and each override is echoed back by the model on the
  step it was applied. The EnergyPlus bundle's duct static pressure and fan speed are synthetic, so its request counts
  are not physical.
- The EnergyPlus path is already integrated through `cosim-http/1.0` and starts on a calendar date without an
  annual pre-roll; it remains the place for the site's own building.

## Running it (local bench only)

Never point these scripts at a station. Both talk only to a local HTTP service.

```bash
# BOPTEST bench: see normalframework/boptest-sdk README (make bench-env build bench-up bench-provision)
node scripts/boptest-closed-loop.mjs --url http://127.0.0.1:18080 \
  --model sim-device/boptest/models/boptest_multizone_office_complex_air.json \
  --engine cdl --start-time 16866000 --minutes 720 --out run.json
node scripts/cdl-reference-check.mjs emit --run run.json --ahu ahu_1 --out oce-input.json
oce-tick replay tr_hook_defaults.jsonld oce-input.json > oce-output.json   # open-control-engine
node scripts/cdl-reference-check.mjs compare --run run.json --ahu ahu_1 --reference oce-output.json --out verdict.json
```

A model configuration (`schema/sim-backend-model.schema.json`) maps NF equipment and Open-FDD roles to the test
case's `_y` measurements and `_u` inputs. A second test case needs only a new configuration file, not a hook change.

## Not done / Phase 1 update

- No 1x real-time window through a **verified isolated** NF instance; `scripts/nf-isolation-probe.mjs` is BLOCKED on
  the local `nf-nf-1` SPA. Stand-in client closed loop remains the accepted hook path; `--realtime 1` paces wall time
  without claiming station acceptance.
- Dashboard engine code 4 + `boptest` source quality are wired; full BACnet sim-device integration of BOPTEST is still
  a follow-up.
- oce-tick SAT independent reference is still NOT RUN (`oce-tick` not installed).
- TrimAndRespond independent off/on conformance is now **83/83** (UnitDelay sample-latch; see D34).
- The BOPTEST bench is linux/amd64 only.
- Scorecard: `docs/ai/PHASE1_COMPARISON_REPORT.md`.


## Implementation follow-up (2026-12-01)

The adapter now rejects duplicate equipment identities and writable ports, verifies configured model units against runtime discovery, rejects writes outside declared input bounds, and preserves API messages in advance traces. Null, empty and non-finite observations retain missing quality instead of becoming zero or minus 273.15 degrees Celsius. Startup failure cleans an allocated session; concurrent advances are rejected; failed stop/release acknowledgements make the pilot fail.

The SDK bridge marks missing observations faulted, preserves genuine numeric zero, and will not dispatch another advance while a completed packet awaits consumption. The timeout qualification uses a deliberately delayed local HTTP responder rather than assuming a live 1 ms request must fail.

The 1,440-sample replay truncation is removed. Full-history regressions cover sample 1,441 for JS and CDL. The supervisor currently retains at most seven days of one-minute fan-on history, then releases its overrides and latches `history_capacity` until a fan-off observation. This is a bounded workaround, not qualified unlimited state persistence; native controller checkpoints remain required for continuous long-lived service. Do not conflate this regression with full upstream CDL conformance: the independent off/on boundary comparison remains unresolved.

The custom site case is not built: the local stack has a PyFMI runtime and prebuilt FMUs but no qualified custom-model exporter/compiler. `tools/site_model_preflight.py` in the SDK inventories a layout/design/native bundle, hashes its inputs, checks identities, and explicitly records NOT_BUILT and unestablished field calibration. Synthetic two-terminal and seven-terminal configurations exercise it without changing source. It is an inventory gate, not an automatic IDF-to-Modelica converter or a complete backend-neutral site manifest.

Current direction: use BOPTEST benchmarks for control testing and retain the native site-model worker. Actual NF scheduler/BACnet/dashboard end-to-end acceptance and a same-site physics comparison are still outstanding. Accelerated stand-in-client runs do not prove those paths.


Compiler setup follow-up: the SDK now contains `tools/compiler/` with a pinned build-only JModelica container and independently checked new FMU/RC examples. The earlier absent-compiler inventory is superseded for those examples. Custom Buildings/Spawn/site-model export and real NF/dashboard acceptance remain unqualified.
