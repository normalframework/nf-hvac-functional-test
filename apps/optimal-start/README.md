# Optimal start

Status: placeholder. No code yet. Formerly a separate repository, now `apps/optimal-start`.

## Scope

Supervisory optimal start for zone groups: start each air handler as late as possible while its zones still reach
the occupied setpoints at occupancy, learning the warm-up and cool-down rates from trended data.

- Inputs from the NF model: occupancy schedule, zone temperatures and setpoints of the zones each AHU serves (by
  `airRef`), outdoor air temperature.
- Output: the AHU's start time, written as a supervisory schedule override at the optimization BACnet priority,
  released when the occupied period starts.
- Dashboard: predicted against actual warm-up, minutes saved, zones late at occupancy, each value labelled with its
  source quality.

## Rules it will follow

- Selection by the NF data model only; no site, equipment or point names, no fixed counts.
- Per-equipment `optimization` scope flags, default OFF, with parent gating ([docs/SCOPE.md](../../docs/SCOPE.md));
  a late zone stays on its local schedule.
- G36 sequences come from LBNL CDL compiled to NF JS with normalframework/obc; any hand-written logic here is a
  reference or cross-check only.
- Simulation first: the JS teaching plant and the EnergyPlus co-simulation, then a separate attended step to a site.

## LBNL CDL

`Buildings.Controls.OBC.Utilities.OptimalStart` has no CXF in normalframework/obc yet, so it has not been translated.
EnergyPlus: the zones and schedules of the `acme_office_cz6a` bundle. See [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md).
