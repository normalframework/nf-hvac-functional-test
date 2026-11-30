# G36 dual-duct terminal units

Status: placeholder. No code yet. Nothing here writes to equipment.

Guideline 36 dual-duct terminal units: cold-duct minimum, mixing with a discharge or an inlet sensor, and snap acting.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.DualDuctColdDuctMin.Controller` | translated, but obc dropped a feedback loop; not usable until fixed upstream |
| `Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.DualDuctMixConDischargeSensor.Controller` | translated, but obc dropped a feedback loop; not usable until fixed upstream |
| `Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.DualDuctMixConInletSensor.Controller` | translated, but obc dropped a feedback loop; not usable until fixed upstream |
| `Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.DualDuctSnapActing.Controller` | translated, but obc dropped a feedback loop; not usable until fixed upstream |

Details and the obc blocker: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). Generated logic will go under a
`generated/` folder and is never edited by hand; bindings use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `zone`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

Needed from `vendor/roles/openfdd-roles.json`: `zone_air_temperature`, `zone_cooling_air_temperature_setpoint`, `zone_heating_air_temperature_setpoint`, `terminal_unit_discharge_air_temperature`, `terminal_unit_discharge_air_total_volume_flow_rate`, `occupancy_status`.

Gaps, no role yet: cold-duct and hot-duct damper commands; cold-duct and hot-duct airflows.

## EnergyPlus

No bundle yet.
