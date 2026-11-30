# Chiller plant

Status: read-only dashboards on the simulator, plus the plant supervisory sequences running in simulation on
in-scope equipment. Nothing in this app writes to equipment. Formerly a separate repository, now `apps/chiller-plant`.

## What it shows

The Chiller plant tab finds every chilled-water plant in the NF model and draws, for the selected plant:

| Panel | Content |
|---|---|
| Plant kW/ton vs load | One point per sample, coloured by wet bulb, over Hartman's all-plant bands (0.5 to 0.7 excellent, 0.7 to 0.85 good, 0.85 to 1.0 fair, above 1.0 needs improvement; centrifugal). Plant = chillers + condenser pumps + tower fans. |
| Plant kW by device and load | Mean kW per load bin, stacked chiller, tower fan and condenser pump; chilled-water pumps beside the stack. |
| Part-load kW/ton | One chiller's kW/ton vs PLR, binned by condenser water entering temperature, over the model curve at each bin. |
| Tower approach vs wet bulb | Approach per running tower cell against the design approach; cells that cannot reach their setpoint are marked. |
| Low-ΔT check | Chilled-water ΔT vs load against design ΔT; samples where a chiller is on for flow rather than load are flagged. |
| Chilled-water plant reset | One simulated day of the supply temperature and DP setpoints with plant requests. |
| Staging map | Placeholder: needs EnergyPlus gap fill. Shows the combinations local staging ran. |

KPIs compare the run as scoped with a run where everything stays on local control. In SI the efficiency axis is
kWe/kWth; in imperial it is kW/ton.

## Data model

Selection is by the NF data model only (`hooks/lib/apps/chiller-plant/plant_model.js`):

- Plants: equipment with `plant` and `chilled` (or `chilledWaterPlant`) markers.
- Plant equipment (chillers, `coolingTower` cells, chilled and condenser water pumps) and the AHUs it serves carry
  `chilledWaterPlantRef` (or `plantRef`). Equipment without the ref is never adopted. Dedicated towers and condenser
  pumps name their chiller in `chillerRef`.
- Ratings come from design attributes on the equipment rows: `designCapacity`, `designPower`, `designFlow`,
  `designHead`, `designApproach`, `minPartLoad`, `drive`; plant rows carry the design temperatures, DP and peak load.
- Points bind by Open-FDD role. Roles the vendored catalog has keep its ids and Haystack markers; the rest are
  plugin-local with a stated gap (tower fan speed and power, condenser water supply setpoint, pump power, condenser
  water flow). Missing ratings or points are listed as model gaps, never defaulted.

Demo building 2 is a SAMPLE large office (`static/demo-chiller-plant.json`: three chillers, three tower cells, three
chilled-water and three condenser pumps, six AHUs). Open it with `?demo=1&building=chiller-plant`. The layout is turned
into NF model rows first, so the dashboards read it exactly as they would read a site.

## Teaching model and sequences

`hooks/lib/apps/chiller-plant/teaching_plant.js` is a closed-form plant for fast tests and the dashboards: chillers in
the EnergyPlus Electric EIR form (CAPFT, EIRFT, EIRFPLR) with illustrative coefficients, towers with a fan-speed
approach model and cube-law fan power, constant-speed condenser pumps, variable-speed chilled-water pumps on DP, and a
ΔT that falls at part load. All output is labelled simulator.

Sequences, from the reference blocks in `hooks/lib/apps/airside-g36/reference/`, run only on equipment the site's scope
enables for optimization ([docs/SCOPE.md](../../docs/SCOPE.md)):

| Sequence | Runs when | Otherwise |
|---|---|---|
| Chiller plant enable from AHU cooling valves | plant and at least one AHU in scope (only in-scope AHU valves count) | local schedule |
| Plant requests and chilled-water plant reset (DP first, then supply temperature) | as above | design setpoints |
| Supply temperature to each chiller | chiller in scope | design supply temperature |
| Condenser water reset (minimum chiller plus fan kW over fan speed, clamped) | tower in scope | design condenser setpoint |
| Staging | never written; local control (capacity and flow) | |

## Co-simulation seam

`sim-device/bindings/sample_office_chiller_plant.worker-cosim-http-1.0.json` declares the plant roles over
`cosim-http/1.0`: outputs (temperatures, flows, DP, wet bulb, device power) and the reset setpoints as intended
controls. No worker bundle exists for this model yet, so nothing counts as supported until a session's capability
discovery lists it. When the worker exposes plant outputs, rows with source quality `eplus_live` and `eplus_fill`
replace the teaching model in the same row shape (`dashboards.js` does not change), and the staging map can be swept.

## Field use

Moving a plant sequence to real equipment is a separate, attended step: review bindings, clamps and timings on site,
run the launch checks, enable scope item by item, and keep the tuned hook in a private repository. Writes go through
`hooks/lib/core/supervisory.js` (optimization priority, clamps, stale-data watchdog, supervisory lock).

## Tests

`tests/chiller-plant.test.mjs`: catalog roles against the vendored file, layout round trip, a differently sized plant,
ref-only membership, the teaching plant with nothing, everything and partial scope, dashboard shapers, demo stamping,
and the co-sim binding.

## LBNL CDL

The dashboards and reference sequences above stay as they are. The LBNL plant sequences
(`Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers`, 71 classes, among them
`Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers.Controller`,
`Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers.SetPoints.ChilledWaterPlantReset` and
`Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers.SetPoints.ChilledWaterSupply`) have no CXF in normalframework/obc yet; cooling
tower sequences are tracked in [cooling-towers](../cooling-towers/). EnergyPlus: the `ashrae901_large_office_chw`
bundle in alfalfa-energyplus-worker. See [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md).
