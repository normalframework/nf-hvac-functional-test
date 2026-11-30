# Cooling towers (G36 chiller plant tower sequences)

Status: placeholder. No code yet. Nothing here writes to equipment.

Guideline 36 cooling tower fan speed, cell staging and basin water level for chiller plants.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers.Towers.Controller` | not attempted: obc has no CXF for this class |

Details and the obc blocker: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). Generated logic will go under a
`generated/` folder and is never edited by hand; bindings use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `cooling_tower`, `pump`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

Needed from `vendor/roles/openfdd-roles.json`: `cooling_tower_fan_command`, `supply_condenser_water_temperature`, `return_condenser_water_temperature`, `condenser_water_pump_command`, `weather_service_air_wet_bulb_temperature`.

Gaps, no role yet: tower fan speed; tower isolation valve commands; basin water level.

## EnergyPlus

Bundle: `ashrae901_large_office_chw` (alfalfa-energyplus-worker).
