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

```json
"optimization": {
  "optimal_start": {
    "schedule_uuid": "<NF schedule uuid>",
    "timezone": "America/Chicago",
    "occupied_heating_setpoint_c": 21.1,
    "occupied_cooling_setpoint_c": 24,
    "outputs": [{ "equipment": "<ahu id>", "role": "supply_fan_command" }],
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
