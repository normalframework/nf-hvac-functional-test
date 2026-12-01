# CDL coverage

Where each HVAC system type stands on the path from the LBNL Modelica Buildings Library control sequences (CDL,
ASHRAE Standard 231P) to Normal Framework (NF) JavaScript hooks. The machine-readable source is
[apps/catalog.json](../apps/catalog.json); `tests/app-catalog.test.mjs` keeps it, the app folders and this table in step.

## Credits

- [normalframework/obc](https://github.com/normalframework/obc), Stephen Dawson-Haggerty's compiler from CDL (CXF
  JSON-LD) to NF JavaScript and NF apps. This repository uses it and sends gaps upstream instead of writing another
  translator.
- [normalframework/gl36-demo](https://github.com/normalframework/gl36-demo), the hand-written NF Guideline 36 plugin
  (zone requests and AHU supply air temperature and static pressure resets) that the reference blocks in
  [apps/airside-g36](../apps/airside-g36/) trace back to.
- The sequences themselves are LBNL's: [Modelica Buildings Library](https://github.com/lbl-srg/modelica-buildings),
  `Buildings.Controls.OBC`.

## What was run

Checked on 2026-11-30 against obc `c8230e8`, gl36-demo `ee441c6` and Buildings master `bdc6ba4` (15.0.0 development):

```bash
pnpm install
npx tsx src/index translate -i ./cxf -o out
```

On Linux the output is identical to the `out/` folder committed in obc. On Windows obc `c8230e8` writes `require()`
paths with backslashes, which JavaScript reads as escapes, so the output does not load; the fix below corrects that. Each
generated module was then loaded and stepped five times with empty inputs. That only shows the code runs; no
generated sequence has been compared with LBNL reference results yet.

## Elementary blocks

obc implements the CDL elementary blocks by hand in its `standard/` folder and translates composite blocks.
Its CDL list matches Buildings master (plus `Logical.TrueHold`, since removed upstream).

| CDL package | Implemented in obc | Missing |
|---|---|---|
| Conversions | 4 of 4 | |
| Discrete | 7 of 7 | |
| Integers | 24 of 24 | |
| Logical | 24 of 26 | `Proof`, `VariablePulse` |
| Psychrometrics | 0 of 3 | `DewPoint_TDryBulPhi`, `SpecificEnthalpy_TDryBulPhi`, `WetBulb_TDryBulPhi` |
| Reals | 52 of 52 | |
| Routing | 14 of 15 | `BooleanVectorReplicator` |
| Utilities | 2 of 2 | |

Counts include the `Sources` subpackages and exclude `Interfaces`, `Types` and `Validation`.

## Composite sequences

obc ships CXF only for `Buildings.Controls.OBC.CDL` and `Buildings.Controls.OBC.ASHRAE.G36` minus the chiller plant
and fan coil units, from a Buildings snapshot older than master.

- Guideline 36: Buildings master has 187 classes (excluding `Types` and `Validation`). obc translated all 106 it has
  CXF for, plus all 115 G36 validation models. 102 of the 106 load and step; 4 throw on empty vector inputs
  (`SumZone` twice, `SingleZone ... Economizers.Subsequences.Limits`, `ZoneGroups.ZoneGroupSystem`), which needs real
  parameters, not a translator fix. Not in obc's CXF: `Plants.Chillers` (71 classes), `FanCoilUnits` (4),
  `ZoneGroups.GroupStatus` and `ZoneStatusDuplicator`, and four AHU set-point classes added or renamed upstream.
- Outside G36: `Buildings.Controls.OBC.Utilities`, `RadiantSystems` and the `Buildings.Templates.Plants.Controls`
  heat pump and heat recovery chiller controls have no CXF in obc. `Utilities.OptimalStart` was exported with
  `lbl-srg/modelica-json` 9c7e7d9 (CXF in the fork's `cxf-mj3/`), translated by the fork and checked against the LBNL
  Dymola results of its three validation models; the others were not attempted.
- Errors that do not matter: the `Types` packages and `Interfaces` connectors have no block to translate, and three
  validation models use non-CDL sources (`Modelica.Blocks.Sources.Sine`, `Buildings.Controls.SetPoints.OccupancySchedule`).

## Feedback loops: fixed in a fork, proposed upstream

obc `c8230e8` removes every edge that closes a loop (`translateGraph` in `src/translator.ts`) and the input stays
unset. In CDL such loops are legal when they pass through a block whose output does not depend on its current input
(`UnitDelay`, `Pre`), so the generated code is wrong wherever this happens:

| Class | Edge removed |
|---|---|
| `G36.Generic.TrimAndRespond` | `uniDel.y` to `add1.u1` |
| `G36.Generic.TimeSuppression` | `pre1` to `lat` |
| `G36.AHUs.MultiZone.VAV.Controller` | `frePro` to `ecoCon` |
| `G36.AHUs.SingleZone.VAV.Controller` | `frePro` to `conEco` |
| `G36.TerminalUnits.SeriesFanCVF.Controller` | `setOve` to `damVal` |
| `G36.TerminalUnits.SeriesFanVVF.Controller` | `setOve` to `damVal` |

With the setpoint feedback gone, trim and respond outputs the clamped change of one step instead of the running
setpoint: starting at 50, limits 0 to 100, trim -1, respond +2 and 3 requests later on, it holds 50, drops to 0 and
sits at 4 instead of trimming to 49, 48, ... and then rising 4 per step.

The fix, in [bbartling/obc](https://github.com/bbartling/obc) commit `f401165` (branch
`fix/feedback-loops-held-output`, proposed to normalframework/obc), reads the held output of a `UnitDelay` or `Pre`
at the start of each step and still updates the block later in the step; `UnitDelay` now outputs the input just before
the sample instant, as CDL's `pre(u)` does. Loops between composite blocks with no such block (the first two
controllers and the series fan-powered units above) are closed with a one-step delay and a warning. It also writes
`require()` paths with forward slashes, so obc now runs on Windows too. Checked with obc's new tests against the LBNL
v11.0.0 reference results (the Buildings version of obc's CXF), stepping at 1 s:

| Validation model | Signals | Before | After |
|---|---|---|---|
| `Generic.Validation.TrimAndRespond` | `trimRespondLogic.y`, `trimRespondLogic1.y` | 6 and 62 of 101 points | 101 and 101 |
| `AHUs.MultiZone.VAV.SetPoints.Validation.SupplyTemperature` | `conTSupSet.TAirSupSet` | fails | 101 of 101 |
| `AHUs.MultiZone.VAV.SetPoints.Validation.SupplyFan` | static pressure set point (`staPreSetRes.y`) | fails | 101 of 101 |
| `Generic.Validation.TimeSuppressionPositiveStartTime` | both outputs | 101 of 101 | 101 of 101 |
| `TerminalUnits.Reheat.Validation.Controller` | `VSet_flow`, `yVal`, `yZonTemResReq` | 101 of 101 | 101 of 101 |
| `CDL.Discrete.Validation.UnitDelay` | `unitDelay1.y` (1 ms step) | fails | matches |

Left for later: the third trim and respond instance in that validation model is switched on 12 microseconds before a
sample instant, which a fixed step cannot resolve (obc `1ef919b` fixed `Ramp`, which treated `startTime` as relative to
when it was created: `TimeSuppressionNegativeStartTime` now matches at 101 of 101);
and the reheat damper output still differs from the reference. `SupplyFan`'s conditional
components (`if have_perZonRehBox`) are translated from a modelica-json 3.x CXF of Buildings v11.0.0 since obc
`240dc73`; `staPreSetRes.y` and the fan speed `ySupFan` (PID) match the reference at all 101 points with `have_perZonRehBox`
true as well as false (obc `fd28044` tests all three instances; before `240dc73` the `have_perZonRehBox = true` fan speed
matched 68 of 101).

The three resets and the CDL blocks they use are vendored in [generated/obc](../generated/obc/README.md), built from
that commit; `apps/catalog.json` marks them `generated`. The other rows keep their result against obc `c8230e8`.

## Systems

| App | Status | LBNL CDL classes (obc result) | Scope kinds (default OFF) | EnergyPlus bundle |
|---|---|---|---|---|
| [functional-test](../apps/functional-test/) | implemented | none (active tests stay JS) | `ahu`, `zone`, `boiler_plant`, `boiler`, `pump` | `acme_office_cz6a` |
| [airside-g36](../apps/airside-g36/) | reference | `G36.AHUs.MultiZone.VAV.SetPoints.SupplyTemperature` (generated)<br>`G36.AHUs.MultiZone.VAV.SetPoints.SupplyFan` (generated) | `ahu`, `zone` | `acme_office_cz6a` |
| [g36-multizone-ahu](../apps/g36-multizone-ahu/) | placeholder | `G36.AHUs.MultiZone.VAV.Controller` (translated, dropped loop)<br>`G36.AHUs.MultiZone.VAV.SetPoints.SupplyTemperature` (generated)<br>`G36.AHUs.MultiZone.VAV.SetPoints.SupplyFan` (generated) | `ahu` | `acme_office_cz6a`, `ashrae901_large_office_chw` |
| [g36-singlezone-ahu](../apps/g36-singlezone-ahu/) | placeholder | `G36.AHUs.SingleZone.VAV.Controller` (translated, dropped loop) | `ahu` | no bundle yet |
| [g36-vav-terminal-units](../apps/g36-vav-terminal-units/) | placeholder | `G36.TerminalUnits.CoolingOnly.Controller` (translated, dropped loop)<br>`G36.TerminalUnits.Reheat.Controller` (translated, dropped loop)<br>`G36.TerminalUnits.ParallelFanCVF.Controller` (translated, dropped loop)<br>`G36.TerminalUnits.ParallelFanVVF.Controller` (translated, dropped loop)<br>`G36.TerminalUnits.SeriesFanCVF.Controller` (translated, dropped loop)<br>`G36.TerminalUnits.SeriesFanVVF.Controller` (translated, dropped loop) | `zone` | `acme_office_cz6a`, `ashrae901_large_office_chw` |
| [g36-dual-duct-terminal-units](../apps/g36-dual-duct-terminal-units/) | placeholder | `G36.TerminalUnits.DualDuctColdDuctMin.Controller` (translated, dropped loop)<br>`G36.TerminalUnits.DualDuctMixConDischargeSensor.Controller` (translated, dropped loop)<br>`G36.TerminalUnits.DualDuctMixConInletSensor.Controller` (translated, dropped loop)<br>`G36.TerminalUnits.DualDuctSnapActing.Controller` (translated, dropped loop) | `zone` | no bundle yet |
| [g36-fan-coil-units](../apps/g36-fan-coil-units/) | placeholder | `G36.FanCoilUnits.Controller` (no CXF in obc) | `zone` | no bundle yet |
| [g36-zone-groups](../apps/g36-zone-groups/) | placeholder | `G36.ZoneGroups.OperationMode` (translated)<br>`G36.ZoneGroups.ZoneStatus` (translated)<br>`G36.ZoneGroups.ZoneGroupSystem` (translated)<br>`G36.ZoneGroups.GroupStatus` (no CXF in obc)<br>`G36.ThermalZones.Setpoints` (translated)<br>`G36.ThermalZones.ControlLoops` (translated) | `ahu`, `zone` | `acme_office_cz6a` |
| [optimal-start](../apps/optimal-start/) | implemented | `OBC.Utilities.OptimalStart` (generated) | `ahu`, `zone` | `acme_office_cz6a` |
| [trim-and-respond](../apps/trim-and-respond/) | placeholder | `G36.Generic.TrimAndRespond` (generated) | `ahu`, `chiller_plant`, `boiler_plant` | `acme_office_cz6a`, `ashrae901_large_office_chw` |
| [chiller-plant](../apps/chiller-plant/) | implemented | `G36.Plants.Chillers.Controller` (no CXF in obc)<br>`G36.AHUs.MultiZone.VAV.SetPoints.PlantRequests` (generated)<br>`G36.Plants.Chillers.SetPoints.ChilledWaterPlantReset` (generated)<br>`G36.Plants.Chillers.SetPoints.ChilledWaterSupply` (generated) | `chiller_plant`, `chiller`, `pump` | `ashrae901_large_office_chw` |
| [cooling-towers](../apps/cooling-towers/) | placeholder | `G36.Plants.Chillers.Towers.Controller` (no CXF in obc) | `cooling_tower`, `pump` | `ashrae901_large_office_chw` |
| [boiler-plant](../apps/boiler-plant/) | placeholder | `OBC.ASHRAE.PrimarySystem.BoilerPlant` (not in Buildings)<br>`OBC.Utilities.SetPoints.SupplyReturnTemperatureReset` (no CXF in obc) | `boiler_plant`, `boiler`, `pump` | `acme_office_cz6a` |
| [heat-pump-plant](../apps/heat-pump-plant/) | placeholder | `Buildings.Templates.Plants.Controls.HeatPumps.AirToWater` (no CXF in obc)<br>`Buildings.Templates.Plants.Controls.MinimumFlow.ControllerHeatPumps` (no CXF in obc)<br>`Buildings.Templates.Plants.Controls.Pumps.Primary.VariableSpeedWithHeatPumps` (no CXF in obc) | `heat_pump`, `pump` | no bundle yet |
| [heat-recovery-chillers](../apps/heat-recovery-chillers/) | placeholder | `Buildings.Templates.Plants.Controls.HeatRecoveryChillers.Controller` (no CXF in obc) | `chiller` | no bundle yet |
| [ground-loop](../apps/ground-loop/) | placeholder | `Buildings.DHC.ETS.Combined.Controls` (unknown) | `plant`, `heat_pump` | no bundle yet |
| [radiant-systems](../apps/radiant-systems/) | placeholder | `OBC.RadiantSystems.Heating.HighMassSupplyTemperature_TRoom` (no CXF in obc)<br>`OBC.RadiantSystems.Cooling.HighMassSupplyTemperature_TRoomRelHum` (no CXF in obc)<br>`OBC.RadiantSystems.Cooling.HighMassSupplyTemperature_TSurRelHum` (no CXF in obc) | `radiant` | no bundle yet |

`airside-g36` stays the hand-ported reference for cross-checks; `functional-test` keeps active tests in JavaScript
(override, timeout, release). Field-tuned parameters stay in each site's private repository.
