# Ground loop and geothermal heat pump systems

Status: placeholder. No code yet. Nothing here writes to equipment.

Ground loop and geothermal heat pump systems. LBNL has no Guideline 36 or other CDL sequence for these under Buildings.Controls.OBC; the nearest LBNL controls are the district energy transfer station controls listed below.

## LBNL CDL sequences

| Class | normalframework/obc |
|---|---|
| `Buildings.DHC.ETS.Combined.Controls` | unknown. District energy transfer station controls, outside Buildings.Controls.OBC; borefield control only in Buildings.Obsolete. Not checked for CDL conformance. |

Details and the obc blocker: [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md). Generated logic will go under a
`generated/` folder and is never edited by hand; bindings use Haystack roles; a per-site adapter does the I/O.

## Scope

Scope entry: equipment kinds `plant`, `heat_pump`, class `optimization`, default OFF, with parent
gating ([docs/SCOPE.md](../../docs/SCOPE.md)).

## Open-FDD roles

None of the vendored roles cover this system yet.

Gaps, no role yet: ground loop supply and return temperature; ground loop flow; borefield entering and leaving temperature.

## EnergyPlus

No bundle yet.
