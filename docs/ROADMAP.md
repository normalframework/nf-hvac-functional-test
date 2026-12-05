# Roadmap

Planned direction for this repository and its companions (the CDL to NF JavaScript compiler and the BOPTEST SDK).
Each item is a GitHub issue labelled `roadmap`; the issue holds the scope and the "done when" criteria. Order within a
section is priority order. Nothing here is a commitment to a date.

## 1. Core-only functional testing (first)

Functional testing installs and runs on its own; physics is an optional add-on per project or per unit.

- [#62](https://github.com/normalframework/nf-hvac-functional-test/issues/62) Core-only install with an optional, reversible digital-twin boundary
- [#63](https://github.com/normalframework/nf-hvac-functional-test/issues/63) Acceptance tests: core-only, legacy config and mixed twin/telemetry equipment
- [#71](https://github.com/normalframework/nf-hvac-functional-test/issues/71) Open, platform-neutral evidence export for fault detection tools

## 2. CDL compiler qualification

Generated Guideline 36 hooks count as qualified only after these pass.

- [#67](https://github.com/normalframework/nf-hvac-functional-test/issues/67) Strict handling of algebraic loops
- [#68](https://github.com/normalframework/nf-hvac-functional-test/issues/68) Timing comparator and reference-trace qualification
- [#69](https://github.com/normalframework/nf-hvac-functional-test/issues/69) Known translation gaps and parity floors (conditionals, Ramp, SupplyFan)
- [#77](https://github.com/normalframework/nf-hvac-functional-test/issues/77) PID previous-step error regresses the MZ economizer trace

## 3. Optional simulation end to end

- [#65](https://github.com/normalframework/nf-hvac-functional-test/issues/65) Multizone office model: initialization fails before the first closed-loop step (bug)
- [#64](https://github.com/normalframework/nf-hvac-functional-test/issues/64) BOPTEST lifecycle and failure tests
- [#66](https://github.com/normalframework/nf-hvac-functional-test/issues/66) Qualify hooks, bridge and dashboard together on an isolated simulation-only NF station
- [normalframework/boptest-sdk#6](https://github.com/normalframework/boptest-sdk/issues/6) Qualify the next BOPTEST release before moving the pin

## 4. Other platforms

- [#70](https://github.com/normalframework/nf-hvac-functional-test/issues/70) Port to a BAS supervisory platform: Java module and published wire sheets

## 5. Engineering lessons and shared equations

- [#73](https://github.com/normalframework/nf-hvac-functional-test/issues/73) Energy-recovery wheel and cooling coil
- [#74](https://github.com/normalframework/nf-hvac-functional-test/issues/74) Hydronic system and pump/system curves
- [#75](https://github.com/normalframework/nf-hvac-functional-test/issues/75) Shared engineering equations and parity fixtures with the Open-FDD Python package

## 6. Lowest priority

- [#72](https://github.com/normalframework/nf-hvac-functional-test/issues/72) Simulation engines: EnergyPlus co-sim vs BOPTEST, and when a twin is worth it

## Rules that apply to every item

- Simulation first; field writes stay a separate, attended step with dry-run as the default.
- Report fixture, simulator-physics and real-station evidence separately. Never substitute invented or stale readings
  to make a test pass, and never lower a threshold just to merge.
