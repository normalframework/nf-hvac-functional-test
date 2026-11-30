# Air-to-water heat pump plant

Status: placeholder. No code yet. Nothing here writes to equipment.

LBNL plant template controls for air-to-water heat pump plants: enable, staging, heating or cooling mode, minimum flow and primary pumps.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.Templates.Plants.Controls.HeatPumps.AirToWater` | not attempted: obc has no CXF for this class. Templates package, outside Buildings.Controls.OBC; CDL conformance not checked. |
| `Buildings.Templates.Plants.Controls.MinimumFlow.ControllerHeatPumps` | not attempted: obc has no CXF for this class. Templates package, outside Buildings.Controls.OBC; CDL conformance not checked. |
| `Buildings.Templates.Plants.Controls.Pumps.Primary.VariableSpeedWithHeatPumps` | not attempted: obc has no CXF for this class. Templates package, outside Buildings.Controls.OBC; CDL conformance not checked. |

Details and the obc blocker: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). Generated logic will go under a
`generated/` folder and is never edited by hand; bindings use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `heat_pump`, `pump`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

Needed from `vendor/roles/openfdd-roles.json`: `supply_hot_water_temperature`, `return_hot_water_temperature`, `supply_chilled_water_temperature`, `return_chilled_water_temperature`, `compressor_operating_status`, `hot_water_reset_request_count`, `chilled_water_reset_request_count`, `weather_service_air_temperature`.

Gaps, no role yet: heat pump enable command; heat pump heating or cooling mode command.

## EnergyPlus

No bundle yet.
