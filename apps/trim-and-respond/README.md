# Generic Guideline 36 trim and respond

Status: placeholder. No code yet. Nothing here writes to equipment.

The Guideline 36 generic trim and respond block that the air handler and plant resets are built on.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.Controls.OBC.ASHRAE.G36.Generic.TrimAndRespond` | generated from the obc feedback-loop fix and checked; see [generated/obc](../../generated/obc/README.md) |

Details: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). The generated block is in `generated/obc/` and is never
edited by hand; no hook uses it yet. Bindings will use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `ahu`, `chiller_plant`, `boiler_plant`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

Needed from `vendor/roles/openfdd-roles.json`: `discharge_air_static_pressure_reset_request_count`, `chilled_water_reset_request_count`, `hot_water_reset_request_count`.

## EnergyPlus

Bundle: `acme_office_cz6a`, `ashrae901_large_office_chw` (alfalfa-energyplus-worker). Through the air handler and plant apps that use it.
