# Optimal start

Status: implemented (simulation). Supervisory optimal start for zone groups: start each air handler as late as possible
while its zones still reach the occupied setpoints at occupancy, learning the warm-up and cool-down rates from the
hook's own samples.

The sequence is the LBNL CDL block `Buildings.Controls.OBC.Utilities.OptimalStart`, exported to CXF with
`lbl-srg/modelica-json` and compiled to JavaScript by the obc fork (`generated/obc/`, never edited by hand; see
[docs/CDL_COVERAGE.md](../../docs/CDL_COVERAGE.md)). The generated block matches the LBNL Dymola results of its three
validation models (`OptimalStartHeating`, `OptimalStartCoolingPositiveStartTime`, `OptimalStartCoolingNegativeStartTime`)
in `tests/optimal-start.test.mjs`.

## Files

- `hooks/optstart.js`: scheduled hook, once a minute (`hooks-update/optstart.json`).
- `hooks/lib/apps/optimal-start/engine.js`: replays the generated block over the stored samples (NF starts a new
  process for each hook run). One heating-only and one cooling-only instance per air handler, fed the zone with the
  largest heating deficit and the zone with the largest cooling excess; the group starts when either says so.
- `hooks/lib/apps/optimal-start/occupancy.js`: occupied now and the time to the next occupancy start from an NF
  schedule, as `Buildings.Controls.SetPoints.OccupancySchedule` gives it to the block.
- `hooks/lib/apps/optimal-start/supervisor.js`: scope, safety and the NF command.
- `scripts/optimal-start-cosim.mjs`: runs the hook core against the EnergyPlus co-simulation (no NF).

## Inputs and outputs

- From the NF model, never by name: the air handler (`type: ahu`) and the zones it `serves`, each zone's
  `zone_air_temperature`, and its `zone_heating_air_temperature_setpoint` / `zone_cooling_air_temperature_setpoint`
  when it has them. Zones without setpoint points use `occupied_heating_setpoint_c` / `occupied_cooling_setpoint_c`
  from the site config; the status labels each critical zone's setpoint source (`point` or `site_config`).
- Occupancy: the NF schedule named by `optimization.optimal_start.schedule_uuid`, read in `timezone`.
- Output: the air handler's `supply_fan_command` or `operating_mode_command`, held at 1 (or `on`) through one NF
  command (`optstart-<ahu>`) from the start the block computes until the occupied period begins, then cancelled.
- Zone sample: the critical zones are picked from a random `zone_sample_fraction` of the in-scope zones (default
  0.3, at least one), drawn again each local day and the same for every run of that day (seeded by air handler and
  date). The status lists the sampled zones (`zones.sampled`, `zones.sample_day`). Set it to 1 to use every zone.
- Recirculation while unoccupied: when `outdoor_air_intake_damper_position_command` is in `outputs`, the same command
  holds it at 0 for the whole unoccupied period, the pre-occupancy start included (`mode: unoccupied_recirculation`
  before the start, `mode: start` during it), and releases it with the fan at occupancy.

```json
"optimization": {
  "optimal_start": {
    "schedule_uuid": "<NF schedule uuid>",
    "timezone": "America/Chicago",
    "occupied_heating_setpoint_c": 21.1,
    "occupied_cooling_setpoint_c": 24,
    "zone_sample_fraction": 0.3,
    "outputs": [
      { "equipment": "<ahu id>", "role": "supply_fan_command" },
      { "equipment": "<ahu id>", "role": "outdoor_air_intake_damper_position_command" }
    ],
    "dry_run": false
  }
}
```

## Safety (same model as the airside resets, docs/SAFETY_CLASSES.md)

- Per-equipment `optimization` scope flags, default OFF, with parent gating ([docs/SCOPE.md](../../docs/SCOPE.md)):
  only in-scope air handlers are touched and only in-scope zones under them are read.
- Dry run unless both the site `dry_run` and `optimization.optimal_start.dry_run` are false.
- A functional test pre-empts: while a run is active every start is released.
- Watchdog: zone temperatures older than `max_input_age_s` (300 s) are ignored; with no fresh zone, or no readable
  schedule, the start is released.
- Clamps: never earlier than `t_opt_max_s` (CDL `tOptMax`, 3 h) before occupancy; the written value is limited to 0..1.
- Priority: the airside priority gate (optimization priority, numerically above the functional test, or
  `shared_priority`), and a command lease (`command_lease_s`) renewed every run.
- The CDL block takes its start time when the next occupancy comes within `tOptMax`. A hook first enabled inside
  that window starts the next day.

## LBNL CDL

`Buildings.Controls.OBC.Utilities.OptimalStart` (Modelica Buildings, lbl-srg/modelica-buildings `bdc6ba4`).
EnergyPlus: the `acme_office_cz6a` bundle; see `scripts/optimal-start-cosim.mjs`.

## Closed-loop EnergyPlus results

`acme_office_cz6a` (36 zones, one packaged VAV), 2010-01-12 to 01-14, occupancy 07:00 to 18:00, setback 15.6 / 26.7 °C,
occupied 21.1 / 24 °C. `node scripts/optimal-start-cosim.mjs --mode optstart --begin 01-12 --days 3 ...`. Zone
temperatures and the outdoor air fraction are EnergyPlus outputs; every zone is measured, sampled or not.

| | `--oa on --zone-sample 0.3` | `--oa off --zone-sample 1` |
|---|---|---|
| System start (all three mornings) | 04:02 (tOptMax cap) | 04:02 (tOptMax cap) |
| Zones the hook read | 11 of 36, a new set each day | 36 |
| Outdoor air fraction, fan on before occupancy (max) | 0.000 | 0.191 |
| Outdoor air fraction, first occupied hour (mean) | 0.187 | 0.191 |
| Coldest zone at 07:00, °C | 21.10 / 20.39 / 19.61 | 21.04 / 19.60 / 18.81 |
| Minutes until every zone is in band | 0 / 5 / 103 | 0 / 15 / 127 |
| Fan kWh before occupancy | 2.14 / 1.59 / 3.03 | 2.14 / 1.59 / 3.18 |

The start hit the tOptMax cap each morning of this cold week, so the zone sample did not move it and the only
difference left between the runs is the outdoor air hold.