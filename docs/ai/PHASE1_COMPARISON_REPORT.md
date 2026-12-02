# Phase 1 comparison report — BOPTEST office controls blessing

Date: 2026-12-01. Outcome: **`BENCHMARK_PATH_ACCEPTED_SITE_MODEL_PENDING`** with NF station 1x **BLOCKED**.

Identity pins: [BUILD_IDENTITY_2026-12-01.md](BUILD_IDENTITY_2026-12-01.md). Raw runs under `docs/ai/evidence/`.

## Scorecard

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Independent CDL vs generated JS (TrimAndRespond events, incl. off/on) | **PASS** | OpenModelica=OCE fixture 83/83 after UnitDelay sample-latch fix. `tests/cdl-conformance-harness.test.mjs`, `tests/fixtures/cdl/trim_and_respond_omc_compare.csv`. OBC `2b5f660` + UnitDelay fix vendored; manifest updated. |
| 1b | SAT independent oce-tick reference | **NOT RUN** | `oce-tick` not on PATH. SupplyTemperature still covered by generated unit tests vs LBNL behaviour in `tests/obc-generated.test.mjs` (PASS). |
| 2 | Hand-ported JS equivalence | **PASS** with documented intentional difference | Respond steps: CDL adds trim+respond; field port responds without extra trim (`tests/obc-generated.test.mjs`). |
| 3 | NF wrapper timing / persistence / safety | **PASS** (existing) | 1441-sample replay + `history_capacity` latch tests remain green. Unlimited checkpoints still unqualified. |
| 4 | Real FMU physical response (BOPTEST) | **PASS** (benchmark) | Matched `cdl`/`js` 60-min complex-office sessions: DSP/SAT echo 174/174; release restored model control; mean |dp−sp| ≈ 63 Pa, mean |DAT−SAT| ≈ 0.58 K while fan on; pressure-request rows 42. Second topology simple-air 30 min completed without hook-source edits. Custom ACME BOPTEST **BLOCKED**. |
| 5 | Isolated NF / bridge / dashboard at 1x | **BLOCKED** / partial | `scripts/nf-isolation-probe.mjs` → BLOCKED (SPA HTML, no sim-only inventory proof). Dashboard engine code **4** + `boptest` quality wired (`hooks/lib/sim/boptest_bridge.js`, overview/psychro). Accelerated stand-in closed loop remains the accepted hook path; `--realtime 1` available on `boptest-closed-loop.mjs` but not a station run. |
| 6 | Custom site / field-twin readiness | **BLOCKED** | Buildings/Spawn compile UNSUPPORTED on JModelica image; ACME BOPTEST case not built. Native EnergyPlus worker retained. |

## Commands run

```text
node --test tests/cdl-conformance-harness.test.mjs tests/obc-generated.test.mjs
node scripts/boptest-closed-loop.mjs --url http://127.0.0.1:18080 --model sim-device/boptest/models/boptest_multizone_office_complex_air.json --engine cdl --start-time 16866000 --minutes 60 --out docs/ai/evidence/boptest-complex-cdl-60.json
node scripts/boptest-closed-loop.mjs ... --engine js --out docs/ai/evidence/boptest-complex-js-60.json
node scripts/boptest-closed-loop.mjs ... simple_air ... --minutes 30 --out docs/ai/evidence/boptest-simple-cdl-30.json
node scripts/score-boptest-physics.mjs docs/ai/evidence/boptest-complex-cdl-60.json
node scripts/nf-isolation-probe.mjs
```

## UnitDelay fix (62/83 → 83/83)

`u_internal` latches only inside `sampleTrigger`. Inter-sample TrueDelay edges that change the trim/respond sum no longer rewrite the delay memory, matching Buildings `when sampleTrigger then u_internal=u; y=pre(u_internal)`. Dymola v11 standalone UnitDelay / Generic TrimAndRespond reference files in the OBC checkout still fail and need regeneration against post-Buildings #3953 semantics; SupplyFan / SupplyTemperature Dymola refs in that checkout still pass.

## What this does not claim

Not a qualified field twin. Not full G36 conformance. Not real NF scheduler/BACnet 1x acceptance. Not custom ACME-as-BOPTEST.
