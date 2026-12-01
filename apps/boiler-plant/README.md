# Boiler plant

Status: placeholder. No code yet. Formerly a separate repository, now `apps/boiler-plant`.

## Scope

Supervisory optimization for hot-water plants, built the same way as the chiller plant app:

- Hot-water supply temperature and pump differential pressure reset from heating requests (trim and respond).
- Boiler enable and staging with minimum on and off times.
- Read-only dashboards first: plant efficiency against load, return temperature against the condensing threshold,
  and staging, each value labelled with its source quality.

The hot-water waterside functional test already exists in [functional-test](../functional-test/); this app is the
continuous optimization side, safety class Optimization (see [docs/SAFETY_CLASSES.md](../../docs/SAFETY_CLASSES.md)).

## Rules it will follow

- Selection by the NF data model only: hot-water plants by Haystack markers, plant equipment and reheat coils by
  their plant ref. No site, equipment or point names, no fixed counts.
- Every boiler, pump and plant has its own `optimization` scope flag, default OFF ([docs/SCOPE.md](../../docs/SCOPE.md)).
- G36 sequences come from LBNL CDL compiled to NF JS with normalframework/obc; any hand-written logic here is a
  reference or cross-check only.
- Simulation first: the JS teaching plant and the EnergyPlus co-simulation, then a separate attended step to a site.

## LBNL CDL

No boiler plant sequence is merged in the Buildings library: `Buildings.Controls.OBC.ASHRAE.PrimarySystem.BoilerPlant`
exists only in the open pull request lbl-srg/modelica-buildings#2700 (branch
`issue2180_BoilerPlant_MainController_oct_2021`, last commit 2026-10-08). The generic
`Buildings.Controls.OBC.Utilities.SetPoints.SupplyReturnTemperatureReset` has no CXF in normalframework/obc yet.
EnergyPlus: the hot-water plant in the `acme_office_cz6a` bundle. See [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md).
