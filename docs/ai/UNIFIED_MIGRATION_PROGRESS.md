# Unified simulation migration ledger

Updated December 3, 2026 (Central). Work is in progress; this is not a retirement signoff.

## Architecture and merged delivery

Use NF hooks/dashboards -> thin adapter -> upstream BOPTEST-Service -> declared model FMU. Upstream owns
sessions, queue/worker allocation, initialization, advance, results and stop. The experimental custom
coordinator/client is quarantined research outside the production path, not a dependency to revive.

- SDK [PR #2](https://github.com/normalframework/boptest-sdk/pull/2) merged at `5e5bdf79b04ebae8e9faa6f9982edce2cfb024f2`.
  BOPTEST is pinned to v0.9.0, SHA `9b1610bf7a108826bb3d22c72bffd2d71d7bb0a9`. SDK graph validation is
  `project_model/graph.py`; there is no production `unified_sim` server.
- NF [PR #57](https://github.com/normalframework/nf-hvac-functional-test/pull/57) merged at
  `d09af27b8e8f5bd579a57cda262dcf145ec7d5df`. Remote Node20/22 gates passed. A clean Linux-container full check
  passed, including coverage, generated artifacts, role sync and the high-severity dependency audit gate.
- A fresh December 3 Windows `npm run check` reported 519 unit tests passing, then failed a coverage assertion
  that run numbers and the manifest be written before the run ends. A filesystem race is suspected but unconfirmed;
  its log records a temporary-file rename error. A fresh clean Linux-container `npm run check` then passed,
  including coverage, example validation and the identifier scan. The Windows attempt remains a failure.
- NF validates model/map bindings, rejects invalid commands, faults missing readings, verifies cadence and
  checkpoints advance intent before dispatch. It refuses blind replay after ambiguous/crashed advances.
- Sparse catalogs and view filtering keep legacy records outside the configured project out of the simulator
  view. Multiple bindings remain ambiguous without explicit selection. A fingerprint does not verify an FMU.
  No global NF records were deleted. In-memory sensor-quality tests do not qualify real device transport.

## Standalone small model and UI

The [SDK PR #5](https://github.com/normalframework/boptest-sdk/pull/5) source-view and Run/Stop update merged
December 3 at `ca0935a9894a3026634f36d702a57eb23f7fb5a2`. The thermostat has serialized Run/Stop controls
and a repeating minute indicator. Algorithm inspection is a separate source-only page with Modelica source,
the native static G36 CDL diagram/source, and plain thermostat source; it does not show a live wiring diagram
or inferred internal CDL activity. NF/OpenFDD-style theme and Celsius/Fahrenheit switches persist preferences.
Commands remain SI/K; display toggles do not advance the model. The UI passed 20 offline browser tests and a
real 40-step run, including desktop/mobile theme and unit checks; PR #5 additionally verified 40 manual steps,
three automatic steps, release, and the 390 px layout. The optional BACnet bridge and CLI/graph/qualification tools are retained. The coupled example source is in the SDK repository
at [`examples/single-zone-spawn/`](https://github.com/normalframework/boptest-sdk/tree/3cf7973/examples/single-zone-spawn),
and its qualification summary is in [`docs/SINGLE_ZONE_QUALIFICATION.md`](https://github.com/normalframework/boptest-sdk/blob/3cf7973/docs/SINGLE_ZONE_QUALIFICATION.md).

Bounded upstream BOPTEST v0.9.0 qualification is complete for both controller variants. The G36 case ran 20
60-second heat-hold steps, 20 active-zero steps and release; room temperature rose 8.604 K under heat and fell
5.953 K under zero hold. The plain thermostat case ran ten 60-second steps with 25°C heat and 31°C cool setpoints,
then released; room temperature rose 5.356 K. Both runs stopped cleanly; archived executed FMUs matched their
staged hashes, and EnergyPlus final reports recorded successful completion with zero warnings/severe errors.

The G36 browser UI also completed 40 manually initiated one-minute steps: room temperature rose 4.014 K, the
24.0°C display at 2400 simulated seconds matched the API, and release/stop passed without browser errors. An
independent parent UI run repeated the result. These receipts qualify the small SDK example and its browser UI;
they do not qualify NF-generated JavaScript hooks, NF station transport, a calibrated site twin, or annual energy
claims. The ideal sensible HVAC model is not a detailed RTU or refrigerant-cycle model.

## Retained experiments and current station status

- An earlier complex-office generated-CDL driver passed 120 accelerated minute steps under its then-current
  scorer. This is retained evidence, not a new run of the final merged NF path.
- Earlier simple-office runs failed tracking/release at 120 steps; at 720 steps tracking passed but release
  remained inconclusive because held and native setpoints coincided. The explicit release probe does not
  retroactively make those runs pass.
- Latest shared development-station inventory was read-only. It found both BACnet-device and local-object
  simulator namespaces, running hooks and no established network isolation. Hooks, points and OpenFDD services
  were untouched. Historical 1x activity is not fresh 30-interval physical/station/dashboard acceptance.
- Annual seed psychrometric/nonconvergence diagnostics remain unresolved for annual engineering claims.
  Finite minute samples and ideal gas-power algebra do not clear those warnings.

## Remaining gates

Finish independent CDL-to-JS source conformance, isolated NF hook/
transport and rendered NF dashboard acceptance, and required native site/capability migration. Retain raw
model/time, rejected-command, release, restart and diagnostic evidence. A generic benchmark is not a calibrated
site twin. The native capability matrix is in SDK `docs/NATIVE_MIGRATION_INVENTORY.md`.

Alfalfa remains available; no repository was archived or native service stopped. X/Y/Z in
`UNIFIED_SIM_TWIN_IMPLEMENTATION.md` remain mandatory. Preserve required models, generators, licenses and the
verified offline archive/recovery path. Do not mark migration complete while those gates fail.
