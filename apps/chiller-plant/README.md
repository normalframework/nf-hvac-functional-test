# Chiller plant

Status: read-only dashboards on the simulator, the plant supervisory sequences running in simulation on in-scope
equipment, and one optimization hook (`hooks/chwreset.js`, chilled water plant reset) that writes only a plant
setpoint the site config allow-lists, and is off and in dry run by default. Formerly a separate repository, now
`apps/chiller-plant`.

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

## Chilled water plant reset hook (LBNL CDL, obc-generated)

`hooks/chwreset.js` runs once a minute (`hooks-update/chwreset.json`). It chains three LBNL CDL blocks. Each one is
compiled by obc (bbartling/obc fix/feedback-loops-held-output) into `generated/obc/` and checked against the LBNL
Dymola reference results:

| Block | Use | Check |
|---|---|---|
| `Buildings.Controls.OBC.ASHRAE.G36.AHUs.MultiZone.VAV.SetPoints.PlantRequests` | Chilled water reset requests per air handler, from its supply air temperature, setpoint and cooling valve | `tests/chiller-reset.test.mjs`: 101/101 reference points on all four outputs |
| `Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers.SetPoints.ChilledWaterPlantReset` | Plant reset 0..1 by trim and respond on the summed requests; reset to 0 with every pump off | obc `test/chilled-water-plant-reset.test.cjs`: 101/101 (plaRes, devRes) |
| `Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers.SetPoints.ChilledWaterSupply` | Reset to the differential pressure setpoint (0..0.5) and the supply temperature setpoint (0.5..1) | obc: 101/101 (dpChiWatSet[1], TChiWatSupSet) |

It uses the same safety model as the airside and optimal start hooks:
- **Off by default.** A plant is only touched when the per-site scope enables it for optimization and `optimization.chiller_plant_reset.outputs` allow-lists the setpoint with a min and max.
- **Chilled water plants only.** A plant counts only when it binds `supply_chilled_water_temperature_setpoint`; a hot water plant is ignored.
- **Requesting air handlers.** They come from `optimization.chiller_plant_reset.air_handlers.<plant>`, not from the plant's `serves`, because that would make the plant the air handlers' scope parent. Only in-scope air handlers send requests. An air handler without a cooling valve point counts the valve as 0. A plant-level `chilled_water_reset_request_count` replaces the air handler requests when it is bound.
- **Dry run** unless the site config and the block both say `dry_run: false`.
- **Functional tests pre-empt** the hook.
- **Watchdogs.** A missing or stale pump status releases the plant, and so do all pumps off.
- **Clamps.** Values are clamped to the allow-list and to the role limits.
- **Priority** uses the same gate as the airside hook.
- **One NF command per plant** (`chwreset-<plant>`) with a lease. Later updates are written with `cancel_on_conflict` false.

Timing follows the CDL:
- After a pump starts, the reset holds at 1 (the lowest supply temperature) for `delTim` plus one `samplePeriod` (default 900 + 300 s).
- It then trims 0.02 every 300 s and responds 0.03 per request above 2 (at most 0.07).
- `holTim` (900 s) stops it changing direction more often than that.

NF starts a new process for every hook run, so the hook stores the samples since the last pump start (at most 1440) and replays them. After 24 h of continuous pump run, the replay therefore starts from the reset's initial value at the window start (a known limit).

`chaPro` (chiller staging in progress) is false: this hook does not stage chillers, and `Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers.Controller` (the full plant controller) has no CXF in obc.

### Closed loop on EnergyPlus

`scripts/chiller-reset-cosim.mjs` drives the `ashrae901_large_office_chw` worker bundle through the hook core (no NF). Setup:
- One day, 21 July, 1-min step.
- Allow-list 5.56..15.56 C.
- Requests from the three VAV air handlers.
- Source: EnergyPlus outputs through cosim-http/1.0; kWh are summed per minute.

| Run | CHWS (C) | Chiller kWh | CHW pump kWh | Plant kWh (synthetic total) | Minutes any DAT >= SP + 2 K | Minutes any DAT >= SP + 1 K | Minutes any valve > 95 % |
|---|---|---|---|---|---|---|---|
| Base (plant schedule) | 6.7 | 2128.9 | 81.6 | 3682.1 | 255 | 257 | 0 (max 64.6 %) |
| Reset, requests from supply air temperature only | 5.56..13.56 | 1959.8 | 206.5 | not recorded | 557 | 918 | not bound |
| Reset, supply air temperature and cooling valve | 5.56..12.36 | 1996.8 | 177.0 | 3720.5 | 215 | 299 | 631 |

What the runs show:
- **Without the valve signal**, requests come only when the supply air is already 2 to 3 K warm. The reset then limit-cycles at coil saturation, and comfort suffers.
- **With the valve**, requests come at 95 % open, before the supply air drifts. Supply air stays at set point about as often as in the base run.
- **Energy:** chiller energy falls 6.2 %, but the variable-speed chilled water pumps move more water. On this day the plant total is 1.0 % higher.
- **Bundle limits:** this bundle resets the supply temperature only. The reset stays above 0.5, so the dp half of the sequence is not exercised. The plant has no dp setpoint actuator.
- **Pump status:** the site config binds one point per role, so the script feeds "any primary chilled water pump running" (pump electricity rate > 0) as the pump status.

## LBNL CDL

The dashboards and reference sequences above stay as they are. Of the LBNL plant sequences
(`Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers`, 71 classes):
- `Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers.SetPoints.ChilledWaterPlantReset` and `Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers.SetPoints.ChilledWaterSupply` are generated (above).
- `Buildings.Controls.OBC.ASHRAE.G36.Plants.Chillers.Controller` has no CXF in normalframework/obc yet.
- Cooling tower sequences are tracked in [cooling-towers](../cooling-towers/).

EnergyPlus: the `ashrae901_large_office_chw` bundle in alfalfa-energyplus-worker. See [docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md).
