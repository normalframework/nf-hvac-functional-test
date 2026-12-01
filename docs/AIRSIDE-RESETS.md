# Airside resets (hooks/airside.js)

The `airside` hook runs once a minute and applies the Guideline 36 duct static pressure and supply air temperature
trim and respond to each air handler in the data model, as supervisory setpoints. It is an optimization-class writer
([SAFETY_CLASSES.md](SAFETY_CLASSES.md)) and is off until three things are all set:

1. The per-site scope enables the air handler for `optimization` ([SCOPE.md](SCOPE.md)). Parent gating applies: zones
   enabled under an air handler that is not enabled do nothing, and the air handler is released (`out_of_scope`).
   Only enabled zones send requests.
2. The site config lists the output under `optimization.airside.outputs` with a `min` and `max`. An output that is not
   listed is computed and never written.
3. Both the site `dry_run` and `optimization.airside.dry_run` are `false`. Either one missing means dry run.

## Engines

The `airsideEngine` app option picks the logic. Both take the same inputs and parameters (`engines.js` `DEFAULTS`) and
are replayed from the stored input history each run, because NF starts a new process for every hook run.

| Value | Logic |
|---|---|
| `js` (default) | Hand-ported reference blocks, `hooks/lib/apps/airside-g36/reference/trim_respond.js` |
| `cdl` | LBNL CDL compiled by obc, `generated/obc/` (`G36.Generic.TrimAndRespond` for static pressure, `G36.AHUs.MultiZone.VAV.SetPoints.SupplyTemperature`), never edited by hand |

### Start-up delay

Both engines hold the initial set point for the delay plus one time step (`delaySec + periodSec`, 12 minutes with the
defaults) after the supply fan starts, then trim on the same samples. That is how the CDL `TrimAndRespond` behaves: its
sampler also fires at the end of the delay, but it reads the enable signal from just before that instant, so the
first trim lands one time step later (checked against the LBNL reference in normalframework/obc). The field program
behind the `js` engine trimmed at the end of the delay, two minutes earlier, so the `js` engine is given the longer
start-up delay. `tests/airside-supervisor.test.mjs` checks that both engines give the same set point every minute for
the first 20 minutes.

### Supply air temperature between samples

The field program behind `createSatTR` updates its output only on trim-and-respond samples. Guideline 36 5.16.2.3
and the CDL `SupplyTemperature` block hold T-max between samples but keep resetting the setpoint from the outdoor air
temperature every step. The port is left as the field program wrote it; the `js` engine (`engines.js`) applies the
outdoor air reset on the minutes in between, so both engines give the same SAT setpoint every minute.
`tests/airside-supervisor.test.mjs` checks this on an outdoor air ramp. In a 120-minute closed-loop EnergyPlus run
(`scripts/airside-closed-loop.mjs`, 07-21 from 06:02) the SAT setpoints differed in 54 minutes before and in none after.
The static pressure setpoints in that run still part once requests exceed the ignore count (07:46, 8 requests: +32 Pa
per sample in `js`, +20 Pa in `cdl`). That is the respond difference in apps/airside-g36/README.md, kept on purpose.

### Scope history

Switching an air handler's scope off and back on keeps the stored history, so trim and respond carries on where it
was rather than restarting at the initial set point. Only a supply fan start (or switching engines) starts a new
history. This is intended; it is noted here so a test that expects a restart toggles the fan, not the scope.

## Safety

- Functional tests pre-empt: while a run is in `PRECHECK`, `BASELINE`, `STEP`, `RECOVERY`, `RELEASING` or
  `NEEDS_ATTENTION`, every air handler is released (`functional_test_active`) and nothing is written.
- Watchdog: a missing or unreadable input releases the air handler. NF live reads carry no timestamp, so a read that
  returns a value counts as fresh at the time of the read.
- Clamps: every value is clamped to the allow-list range and the role limits (static pressure 0 to 1500 Pa, supply air
  temperature 8 to 25 degC).
- One NF command per air handler (`g36-<equipment>`) with a lease of three hook periods, renewed each run, so a hook
  that stops lets NF release the setpoints on its own. Release cancels the command.
- Priority: NF's command service writes every command at its own `BACNET_PRIORITY`, not at a per-write priority. Writes
  need that priority to equal `optimization.airside.priority` (default 13) and to be numerically above the functional
  test priority. When both share one command service priority, writes need `optimization.airside.shared_priority: true`
  and then rely on the pre-emption above.
  On the NF build tested here every command, whatever priority the caller asks for, lands in BACnet priority slot 12
  (read back from the priority array). That is how NF works and is fine: set `optimization.airside.priority` to the
  command service priority (12) and keep functional tests at a higher-priority (lower-numbered) slot. The hook has no
  workaround for it.

The admin hook's `airside` action shows the last status and can release every airside command.

## Closed-loop results (simulation only)

Measured on the EnergyPlus 26.1 co-sim worker (alfalfa-energyplus-worker, cosim-http/1.0, `acme_office_cz6a`, 1-minute
timestep, 21 July 06:00 to 18:00, 720 steps) with `scripts/airside-closed-loop.mjs`. Source of every value: EnergyPlus
output, or the supervisor's own command where noted.

| | `js` | `cdl` |
|---|---|---|
| Mean supply air temperature command (supervisor) | 12.478 degC | 12.474 degC |
| Mean discharge air temperature (EnergyPlus) | 12.478 degC | 12.475 degC |
| Mean static pressure command (supervisor) | 27.2 Pa | 27.5 Pa |
| First static pressure trim | 06:12 | 06:14 (\*) |
| Static pressure at minimum (25 Pa) | 06:26 | 06:28 |
| Supply fan energy (EnergyPlus) | 61.64 kWh | 61.64 kWh |

(\*) Measured before the start-up delays were lined up (see Start-up delay); both engines now trim first at the
same minute.

Largest difference at any minute: 12 Pa static pressure (16 of 720 minutes, while the CDL block trims one step later),
0.06 K supply air temperature command, 0.07 K discharge air temperature.

What this run does not exercise:

- No zone sent a request all day (0 pressure, 0 cooling requests), so only the trim side ran. The office binding has
  no zone cooling setpoint or cooling loop output, and the zone generator sends no cooling requests without one.
- EnergyPlus has no duct static pressure model. The static pressure setpoint does not change fan energy in the
  co-sim, so both engines show the same fan energy whatever the setpoint.
