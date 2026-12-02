# Standalone single-zone Spawn / BOPTEST experiment

December 1, 2026. This is new executed evidence, separate from the Phase 1 office benchmark and actual NF-station acceptance.

## Location and scope

The runnable app is in the current workstation's Codex `2026-11-28/does/outputs/SINGLE_ZONE_BOPTEST_LAB` directory. Read its README, provenance, raw results and warning receipts. The UI is bound to local port 18220. It imports unmodified upstream BOPTEST 0.9.0 TestCase through a small single-session UI adapter; it does not use a fake physics implementation or change the existing bench service.

The main case genuinely couples EnergyPlus 9.6 envelope/surface physics through Spawn 0.4.3 with a Modelica air balance, Buildings 9.1.1 G36 ThermalZones.ControlLoops and ideal sensible heating/cooling. The zone/surface/material/construction objects match the installed 26.1 `1ZoneUncontrolled.idf` example; a supported official 9.6 IDF is used rather than changing the version header. The native annual reference adds a real gas/DX unitary HVAC template to the installed example. HVAC implementations differ; their energy totals are not a savings comparison.

## What changes the earlier compiler assessment

- JModelica successfully compiled the pure G36 zone-loop block but failed the Spawn/library model on newer impure/external-object syntax.
- OpenModelica 1.27.1, MSL 4.0.0, Buildings 9.1.1 and Spawn 0.4.3 compiled the small coupled FMI 2.0 CS model using CVODE. Sources were not modified to hide unsupported physics.
- The modern compiler binary could not run on the old worker's libc. The lab runtime uses the modern system base with the existing BOPTEST/PyFMI environment/framework copied in. Runtime image is `nf-single-zone/runtime:lab`; exact image ID and source hashes are in the app's provenance.
- This is evidence that a small custom Spawn/BOPTEST case is feasible with a free toolchain. It is not proof that the full site model or any arbitrary library/model combination works.

## Executed results

- Native 26.1 annual RTU reference: 8,760 hourly records, 19,417.0 kWh gas, 646.7 kWh electricity, zero warnings/severe errors.
- Coupled annual: 8,760 BOPTEST hourly advances, modeled gas 13,920.7 kWh, electricity 1,956.6 kWh; approximately 364 seconds runtime.
- Coupled override/release run: 120 one-minute advances passed; separate baseline: 1,440 one-minute advances. The baseline's first 24 hourly temperature and energy samples matched the annual run exactly.
- Both BOPTEST advance intervals are internally subdivided into 30-second FMI intervals by the upstream framework. EnergyPlus zone intervals are 60 seconds. Distinguish these from Modelica internal solver/event handling and from wall-clock scheduling.
- Live UI/API test: zone temperature rose to approximately 24.1 degrees C under a 24-degree heating override; release restored the default setpoint and showed zero heating input. No actual NF hook or station was involved.

## Unresolved diagnostic concern

The coupled annual run emitted EnergyPlus psychrometric warnings: saturation-pressure temperature out of range (one reported intermediate input was -596.97 degrees C) and wet-bulb iteration nonconvergence. Saved hourly temperatures were finite and approximately 19.35 to 26.11 degrees C; this does not prove the warnings harmless. The UI marks annual values illustrative and requiring review. Raw logs remain available. Do not report the coupled run warning-free, field-qualified or fully numerically validated.

## Next NF integration

Use this small case to make independent reference traces and exercise a semantic model adapter. Its exposed inputs are heating/cooling setpoints in K with explicit `_activate` flags; feedback is `TZon_y` in K. It does not yet expose direct normalized heat/cool actuator overrides. To replace its internal G36 loops with generated NF JS, add and validate those actuator interfaces deliberately; setpoint overrides alone do not prove replacement of the internal controller.

The coupled heating/cooling/fan system is an ideal surrogate with fixed capacity/efficiency assumptions. It has no modeled economizer, latent control, duct pressure, equipment curves or complete RTU G36 sequence. Generated-JS conformance, actual isolated NF scheduler/bridge/dashboard acceptance and field-twin qualification remain separate work. Keep the native worker and existing benchmarks.
