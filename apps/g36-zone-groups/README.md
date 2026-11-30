# G36 zone groups, zone status and operating modes

Status: placeholder. No code yet. Nothing here writes to equipment.

Guideline 36 zone groups: zone status, the group operating mode (occupied, warm-up, cool-down, setback, setup, freeze protection), zone setpoints and control loops.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.Controls.OBC.ASHRAE.G36.ZoneGroups.OperationMode` | translated; loads and steps, not yet checked against LBNL reference results |
| `Buildings.Controls.OBC.ASHRAE.G36.ZoneGroups.ZoneStatus` | translated; loads and steps, not yet checked against LBNL reference results |
| `Buildings.Controls.OBC.ASHRAE.G36.ZoneGroups.ZoneGroupSystem` | translated; loads and steps, not yet checked against LBNL reference results |
| `Buildings.Controls.OBC.ASHRAE.G36.ZoneGroups.GroupStatus` | not attempted: obc has no CXF for this class |
| `Buildings.Controls.OBC.ASHRAE.G36.ThermalZones.Setpoints` | translated; loads and steps, not yet checked against LBNL reference results |
| `Buildings.Controls.OBC.ASHRAE.G36.ThermalZones.ControlLoops` | translated; loads and steps, not yet checked against LBNL reference results |

Details and the obc blocker: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). Generated logic will go under a
`generated/` folder and is never edited by hand; bindings use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `ahu`, `zone`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

Needed from `vendor/roles/openfdd-roles.json`: `zone_air_temperature`, `zone_cooling_air_temperature_setpoint`, `zone_heating_air_temperature_setpoint`, `occupancy_status`, `operating_mode_command`, `operating_mode_status`, `weather_service_air_temperature`.

Gaps, no role yet: time to next occupied period; window status.

## EnergyPlus

Bundle: `acme_office_cz6a` (alfalfa-energyplus-worker). Zones and schedules exist; no zone-group controls mapped yet.
