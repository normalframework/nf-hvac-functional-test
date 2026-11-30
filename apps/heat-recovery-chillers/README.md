# Heat recovery chillers

Status: placeholder. No code yet. Nothing here writes to equipment.

LBNL plant template controls for heat recovery chillers: enable and mode.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.Templates.Plants.Controls.HeatRecoveryChillers.Controller` | not attempted: obc has no CXF for this class. Templates package, outside Buildings.Controls.OBC; CDL conformance not checked. |

Details and the obc blocker: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). Generated logic will go under a
`generated/` folder and is never edited by hand; bindings use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `chiller`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

Needed from `vendor/roles/openfdd-roles.json`: `chiller_command`, `chiller_operating_status`, `supply_chilled_water_temperature`, `supply_hot_water_temperature`, `return_hot_water_temperature`.

Gaps, no role yet: heat recovery mode command; hot-side leaving water setpoint.

## EnergyPlus

No bundle yet.
