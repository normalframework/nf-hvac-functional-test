# G36 fan coil units

Status: placeholder. No code yet. Nothing here writes to equipment.

Guideline 36 fan coil units: fan speed, supply air temperature, cooling and heating valves, plant requests.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.Controls.OBC.ASHRAE.G36.FanCoilUnits.Controller` | not attempted: obc has no CXF for this class |

Details and the obc blocker: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). Generated logic will go under a
`generated/` folder and is never edited by hand; bindings use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `zone`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

Needed from `vendor/roles/openfdd-roles.json`: `zone_air_temperature`, `zone_cooling_air_temperature_setpoint`, `zone_heating_air_temperature_setpoint`, `discharge_air_temperature`, `supply_fan_speed_command`, `supply_fan_operating_status`, `cooling_valve_position_command`, `heating_valve_position_command`, `chilled_water_reset_request_count`, `hot_water_reset_request_count`, `occupancy_status`.

## EnergyPlus

No bundle yet.
