# G36 VAV terminal units: cooling only, reheat, parallel and series fan powered

Status: placeholder. No code yet. Nothing here writes to equipment.

Guideline 36 VAV terminal units: active airflow setpoints, damper and reheat valve, system requests and alarms, for cooling-only, reheat and parallel or series fan-powered boxes.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.CoolingOnly.Controller` | translated, but obc dropped a feedback loop; not usable until fixed upstream |
| `Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.Reheat.Controller` | translated, but obc dropped a feedback loop; not usable until fixed upstream |
| `Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.ParallelFanCVF.Controller` | translated, but obc dropped a feedback loop; not usable until fixed upstream |
| `Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.ParallelFanVVF.Controller` | translated, but obc dropped a feedback loop; not usable until fixed upstream |
| `Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.SeriesFanCVF.Controller` | translated, but obc dropped a feedback loop; not usable until fixed upstream |
| `Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.SeriesFanVVF.Controller` | translated, but obc dropped a feedback loop; not usable until fixed upstream |

Details and the obc blocker: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). Generated logic will go under a
`generated/` folder and is never edited by hand; bindings use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `zone`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

Needed from `vendor/roles/openfdd-roles.json`: `zone_air_temperature`, `zone_cooling_air_temperature_setpoint`, `zone_heating_air_temperature_setpoint`, `terminal_unit_discharge_air_temperature`, `terminal_unit_discharge_air_total_volume_flow_rate`, `discharge_air_volume_flow_rate_setpoint`, `damper_position_command`, `terminal_unit_heating_valve_position_command`, `discharge_air_temperature`, `occupancy_status`, `zone_air_co2`.

Gaps, no role yet: terminal unit fan command and status (fan-powered boxes).

## EnergyPlus

Bundle: `acme_office_cz6a`, `ashrae901_large_office_chw` (alfalfa-energyplus-worker). Reheat boxes only; no bundle has cooling-only or fan-powered boxes yet.
