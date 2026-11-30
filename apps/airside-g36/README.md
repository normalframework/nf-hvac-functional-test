# Airside Guideline 36 trim and respond

Status: reference implementation, simulator only. Nothing in this app writes to equipment.

Production Guideline 36 sequences are planned as the LBNL Modelica CDL sequences compiled to NF JavaScript with
[normalframework/obc](https://github.com/normalframework/obc) (see also normalframework/gl36-demo). This app keeps a
small, hand-ported reference of seven field-validated trim and respond blocks so a generated sequence, or a vendor
sequence, can be cross-checked in the simulator against known-good arithmetic.

## Layers

The app is split so each layer can be replaced on its own:

| Layer | Files | Role |
|---|---|---|
| Logic | `hooks/lib/apps/airside-g36/reference/trim_respond.js` (today); CDL-generated modules (later) | Pure functions and closures. No I/O, no point names. |
| Binding | `hooks/lib/apps/airside-g36/binding.js` | Maps Open-FDD roles from the NF data model to the logic's connectors, per AHU and per zone. Reports gaps. |
| Adapter, simulator | `hooks/lib/apps/airside-g36/tr_scenario.js` (JS teaching plant); EnergyPlus over `cosim-http/1.0` (later) | Feeds bound inputs from a plant model and records outputs. |
| Adapter, field | `hooks/lib/core/supervisory.js` with the core writers | Optimization-class writes: priority, clamps, stale-data watchdog, supervisory lock. Not enabled by this app. |

Equipment is selected only through the data model: any AHU with zones whose `airRef` points at it binds. Scope
([docs/SCOPE.md](../../docs/SCOPE.md)) then limits it: trim and respond runs only on an air handler enabled for
optimization, and only enabled zones send requests. The panel on
the Airside tab runs the teaching scenario for the zones the model lists and shows which inputs are bound.

## Reference blocks

`trim_respond.js` exports factories for:

- VAV zone request generator (cooling SAT requests and duct static pressure requests, with importance multipliers)
- AHU duct static pressure trim and respond
- AHU supply air temperature trim and respond with the outdoor air reset of T-max
- AHU/FCU plant request counter (chilled water and hot water)
- Chiller plant enable (N cooling valves, lockouts and minimum run times)
- Hot-water supply temperature trim and respond
- Chilled-water plant reset (differential pressure first, then supply temperature, from one plant reset value)

Departures from the original blocks:

- Units: SI by default (Pa, degC, K, kPa); `units: 'IP'` keeps the original numbers exactly.
- The chiller plant enable takes any number of valves instead of fixed input slots.
- Point status is a string (`ok`, `overridden`, `stale`, `null`, `fault`, `down`, `disabled`, `alarm`).
- The caller passes time (`nowMs`) and owns the execution cadence.
- Output initial values are set explicitly instead of relying on persisted slot values.

Kept on purpose: when a zone has no cooling loop output, the zone generator sends no cooling requests (fail safe). The
vendored Open-FDD roles have no zone cooling loop output role yet, so on models without one the panel shows that gap and
the supply air temperature loop only trims.

## Tests

- `tests/g36-reference.test.mjs`: each block's thresholds, timers, state machines and fail-safes.
- `tests/g36-scenario.test.mjs`: binding on the demo model and on a synthetic two-AHU building; duct static trims to
  SPmin with no requests and responds to requests; supply air temperature follows T-max; zone contributions sum.
- `tests/scope.test.mjs`: trim and respond with 0, 1, 2 and all zones enabled, and with the air handler off.
- `tests/supervisory.test.mjs`: optimization priority, clamps, watchdog, lock pre-emption by a functional test.

## LBNL CDL

normalframework/obc translates `Buildings.Controls.OBC.ASHRAE.G36.AHUs.MultiZone.VAV.SetPoints.SupplyTemperature` and
`Buildings.Controls.OBC.ASHRAE.G36.AHUs.MultiZone.VAV.SetPoints.SupplyFan`, but both use the generic trim and respond
block, where obc drops the setpoint feedback loop. Until that is fixed upstream these reference blocks stay the
cross-check and nothing generated is committed. See [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md).
