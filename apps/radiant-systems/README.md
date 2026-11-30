# Radiant heating and cooling supply temperature

Status: placeholder. No code yet. Nothing here writes to equipment.

LBNL supply water temperature control for high thermal mass radiant heating and cooling.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.Controls.OBC.RadiantSystems.Heating.HighMassSupplyTemperature_TRoom` | not attempted: obc has no CXF for this class |
| `Buildings.Controls.OBC.RadiantSystems.Cooling.HighMassSupplyTemperature_TRoomRelHum` | not attempted: obc has no CXF for this class |
| `Buildings.Controls.OBC.RadiantSystems.Cooling.HighMassSupplyTemperature_TSurRelHum` | not attempted: obc has no CXF for this class |

Details and the obc blocker: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). Generated logic will go under a
`generated/` folder and is never edited by hand; bindings use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `radiant`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

Needed from `vendor/roles/openfdd-roles.json`: `zone_air_temperature`, `zone_air_relative_humidity`, `zone_cooling_air_temperature_setpoint`, `zone_heating_air_temperature_setpoint`.

Gaps, no role yet: slab or surface temperature; radiant supply water temperature and setpoint; radiant valve or pump command.

## EnergyPlus

No bundle yet.
