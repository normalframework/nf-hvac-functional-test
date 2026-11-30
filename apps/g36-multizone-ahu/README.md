# G36 multiple-zone VAV air handler

Status: placeholder. No code yet. Nothing here writes to equipment.

Guideline 36 multiple-zone VAV air handler: supply air temperature and duct static pressure reset, economizer, minimum outdoor air, freeze protection, return and relief fans, plant requests.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.Controls.OBC.ASHRAE.G36.AHUs.MultiZone.VAV.Controller` | translated, but obc dropped a feedback loop; the fix closes it with a one-step delay (no state block in that loop), not checked yet |
| `Buildings.Controls.OBC.ASHRAE.G36.AHUs.MultiZone.VAV.SetPoints.SupplyTemperature` | generated from the obc feedback-loop fix and checked; see [generated/obc](../../generated/obc/README.md) |
| `Buildings.Controls.OBC.ASHRAE.G36.AHUs.MultiZone.VAV.SetPoints.SupplyFan` | generated from the obc feedback-loop fix and checked; see [generated/obc](../../generated/obc/README.md) |

Details and the obc blocker: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). Generated logic will go under a
`generated/` folder and is never edited by hand; bindings use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `ahu`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

Needed from `vendor/roles/openfdd-roles.json`: `discharge_air_temperature`, `discharge_air_temperature_setpoint`, `discharge_air_static_pressure`, `discharge_air_static_pressure_setpoint`, `discharge_air_static_pressure_reset_request_count`, `outdoor_air_intake_temperature`, `mixed_air_temperature`, `return_air_temperature`, `outdoor_air_intake_damper_position_command`, `return_damper_position_command`, `supply_fan_command`, `supply_fan_speed_command`, `supply_fan_operating_status`, `cooling_valve_position_command`, `heating_valve_position_command`, `operating_mode_status`.

Gaps, no role yet: outdoor airflow; supply air temperature reset request count.

## EnergyPlus

Bundle: `acme_office_cz6a`, `ashrae901_large_office_chw` (alfalfa-energyplus-worker).
