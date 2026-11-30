# G36 single-zone VAV air handler

Status: placeholder. No code yet. Nothing here writes to equipment.

Guideline 36 single-zone VAV air handler: supply air temperature and fan speed from the zone loops, economizer, minimum outdoor air, freeze protection.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.Controls.OBC.ASHRAE.G36.AHUs.SingleZone.VAV.Controller` | translated, but obc dropped a feedback loop; not usable until fixed upstream |

Details and the obc blocker: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). Generated logic will go under a
`generated/` folder and is never edited by hand; bindings use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `ahu`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

Needed from `vendor/roles/openfdd-roles.json`: `zone_air_temperature`, `zone_cooling_air_temperature_setpoint`, `zone_heating_air_temperature_setpoint`, `discharge_air_temperature`, `outdoor_air_intake_temperature`, `supply_fan_speed_command`, `cooling_valve_position_command`, `heating_valve_position_command`, `outdoor_air_intake_damper_position_command`, `return_damper_position_command`, `occupancy_status`.

Gaps, no role yet: outdoor airflow.

## EnergyPlus

No bundle yet.
